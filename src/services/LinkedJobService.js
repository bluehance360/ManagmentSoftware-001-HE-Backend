// Linked Title 24 jobs: the DB side. Rules live in ../utils/linkedJobs.js.
// See docs/superpowers/specs/2026-12-08-linked-title24-jobs-design.md.

const mongoose = require('mongoose');
const Job = require('../models/Job');
const JobType = require('../models/JobType');
const User = require('../models/User');
const JobService = require('./JobService');
const { createNotification } = require('./NotificationService');
const { canAccessJob } = require('../utils/jobAccess');
const L = require('../utils/linkedJobs');

const LEAD_LIST_FIELDS = 'title status';
// No site info here: it goes in `linkedSiteInfo`, and only to viewers who can see the programming job.
const LEAD_DETAIL_FIELDS =
  'title status scheduledDate assignedTechnician secondaryAssignedTechnician jobVisitKind parentJob';

function noteEntry(job, userId, notes, extra = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    fromStatus: job.status,
    toStatus: job.status,
    changedBy: userId,
    changedAt: new Date(),
    notes,
    ...extra,
  };
}

function plain(doc) {
  return doc && typeof doc.toObject === 'function' ? doc.toObject() : doc;
}

function annotate(job, path, value) {
  if (typeof job.set === 'function') job.set(path, value, { strict: false });
  else job[path] = value;
}

async function findTitle24JobType() {
  return JobType.findOne({ normalizedName: L.TITLE24_TYPE_KEY }).select('name').lean();
}

/**
 * Create the Title 24 job that follows `lead` (customer, site info and date copied; TENTATIVE).
 * `customTitle` is the name typed for it; blank → "<programming title> – Title 24".
 */
async function createFollowerFor(lead, title24TypeName, userId, customTitle) {
  const follower = await JobService.createJob(
    {
      title: L.followerTitleFor(lead.title, customTitle),
      jobType: title24TypeName,
      customerId: lead.customer?._id || lead.customer,
      companyName: lead.companyName,
      siteInfoMode: lead.siteInfoMode,
      siteInfoText: lead.siteInfoText,
      scheduledDate: lead.scheduledDate,
    },
    userId
  );
  await Job.updateOne(
    { _id: follower._id },
    {
      $set: {
        followsJob: lead._id,
        'statusHistory.0.notes': `Job created as the Title 24 job linked to "${lead.title}"`,
      },
    }
  );
  return follower;
}

async function findFollower(leadId, select) {
  const query = Job.findOne({ followsJob: leadId });
  return select ? query.select(select).lean() : query;
}

async function leadTitleOf(job) {
  const id = job?.followsJob?._id || job?.followsJob;
  if (!id) return '';
  if (job.followsJob?.title) return job.followsJob.title;
  const lead = await Job.findById(id).select('title').lean();
  return lead?.title || 'the programming job';
}

/**
 * Put link info on jobs about to be sent to the web:
 * - `followsJob` populated (title + status; detail also gets date and techs)
 * - detail only: `linkedSiteInfo` on a Title 24 job = the programming job's site info
 *   ({ jobId, siteInfoMode, siteInfoText, documents }) when `user` can see that job, else null
 * - `linkedFollower` on a programming job: { _id, title, status, followReleasedAt } or null
 */
async function attachLinkInfo(jobs, { detail = false, user = null } = {}) {
  const list = (Array.isArray(jobs) ? jobs : [jobs]).filter(Boolean);
  if (!list.length) return;

  const toPopulate = list.filter((j) => j.followsJob && !j.followsJob.title);
  if (toPopulate.length) {
    await Job.populate(toPopulate, { path: 'followsJob', select: detail ? LEAD_DETAIL_FIELDS : LEAD_LIST_FIELDS });
  }
  if (detail) {
    const leadIdsVisible = list
      .filter((j) => j.followsJob?.title && user && canAccessJob(user, plain(j.followsJob)))
      .map((j) => j.followsJob._id);
    const sites = leadIdsVisible.length
      ? await Job.find({ _id: { $in: leadIdsVisible } }).select('title siteInfoMode siteInfoText documents').lean()
      : [];
    const siteByLead = new Map(sites.map((d) => [String(d._id), d]));
    for (const job of list) {
      const site = siteByLead.get(String(job.followsJob?._id));
      annotate(job, 'linkedSiteInfo', L.leadSiteInfo(site, Boolean(site)));
    }
  }

  const followers = await Job.find({ followsJob: { $in: list.map((j) => j._id) } })
    .select('_id title status followReleasedAt followsJob')
    .lean();
  const byLead = new Map(followers.map((f) => [String(f.followsJob), f]));
  for (const job of list) {
    const f = byLead.get(String(job._id));
    const value = f ? { _id: f._id, title: f.title, status: f.status, followReleasedAt: f.followReleasedAt } : null;
    annotate(job, 'linkedFollower', value);
  }
}

/** Message refusing a change made directly to a waiting Title 24 job, or null. */
async function followerGuard(job) {
  if (!L.isWaiting(job)) return null;
  return `This job follows "${await leadTitleOf(job)}". Change that job, or Unlink.`;
}

/** Message refusing Start work on a waiting Title 24 job, or null. */
async function startLock(job) {
  if (!L.isWaiting(job)) return null;
  return `Complete "${await leadTitleOf(job)}" first.`;
}

/**
 * Before assigning / reassigning a programming job: would its waiting Title 24 job accept this
 * primary tech? Certification for the Title 24 type, and availability on the Title 24 job's own
 * dates (they can differ, e.g. after a return visit or a direct edit).
 */
async function checkFollowerAssignable(leadId, primaryTechId) {
  const follower = await findFollower(leadId, 'title jobType status scheduledDate endDate followsJob followReleasedAt');
  if (!follower || !L.isWaiting(follower) || !L.isNotStarted(follower)) return null;
  const certError = await JobService.ensureTechCertifiedForJobType(follower.jobType, [primaryTechId]);
  const unavailableReason =
    !certError && follower.scheduledDate
      ? await JobService.checkTechAvailability(primaryTechId, follower.scheduledDate, follower.endDate)
      : null;
  if (!certError && !unavailableReason) return null;
  const tech = await User.findById(primaryTechId).select('name').lean();
  return L.followerAssignRefusal({ followerTitle: follower.title, techName: tech?.name, certError, unavailableReason });
}

/**
 * Keep a waiting, not-started Title 24 job in step with its programming job.
 * `source` is the programming job after the change (for 'date', the job whose date to copy,
 * e.g. a return visit). Returns the updated Title 24 job, or null when nothing changed.
 */
async function syncFollower(leadId, change, source, user) {
  const follower = await findFollower(leadId);
  if (!follower) return null;
  const plan = L.followerSyncPlan(change, follower, plain(source));
  if (!plan) return null;

  const lead = await Job.findById(leadId).select('title').lean();
  const update = { $set: plan };
  if (plan.status) {
    update.$push = {
      statusHistory: {
        _id: new mongoose.Types.ObjectId(),
        fromStatus: follower.status,
        toStatus: plan.status,
        changedBy: user._id,
        changedAt: new Date(),
        technician: plan.assignedTechnician || null,
        notes: `Kept in step with linked job "${lead?.title || ''}"`,
        ...(plan.assignmentChecklist ? { assignmentChecklist: plan.assignmentChecklist } : {}),
      },
    };
  }
  return Job.findOneAndUpdate({ _id: follower._id, status: follower.status }, update, { new: true });
}

/**
 * Programming is done (completed, or FSR sent to sign) on `job` or its return visit:
 * release the Title 24 job once and tell its tech(s) it can start.
 */
async function releaseFollowerOf(job) {
  const leadId = L.leadIdOf(job);
  if (!leadId) return null;
  const follower = await Job.findOneAndUpdate(
    { followsJob: leadId, followReleasedAt: null },
    { $set: { followReleasedAt: new Date() } },
    { new: true }
  );
  if (!follower) return null;

  const techIds = [follower.assignedTechnician, follower.secondaryAssignedTechnician].filter(Boolean);
  if (techIds.length) {
    const lead = await Job.findById(leadId).select('title').lean();
    // Not excluding the actor: the tech who just finished programming is the one who starts this.
    createNotification({
      type: 'JOB_LINKED_READY',
      message: `Title 24 job "${follower.title}" is ready to start - "${lead?.title || 'the programming job'}" is done.`,
      jobId: follower._id,
      recipientIds: techIds,
    });
  }
  return follower;
}

/** Unlink from either side. The Title 24 job keeps its status and techs and becomes a normal job. */
async function unlink(jobId, user) {
  const job = await Job.findById(jobId).select('_id title status followsJob').lean();
  if (!job) return { error: 'Job not found', status: 404 };

  let follower;
  let lead;
  if (job.followsJob) {
    follower = job;
    lead = await Job.findById(job.followsJob).select('_id title status').lean();
  } else {
    follower = await findFollower(job._id, '_id title status followsJob');
    lead = job;
  }
  if (!follower) return { error: 'This job is not linked to another job.', status: 400 };

  await Job.updateOne(
    { _id: follower._id },
    {
      $set: { followsJob: null },
      $push: { statusHistory: noteEntry(follower, user._id, `Unlinked from "${lead?.title || 'the programming job'}"; now a normal job`) },
    }
  );
  if (lead) {
    await Job.updateOne(
      { _id: lead._id },
      { $push: { statusHistory: noteEntry(lead, user._id, `Title 24 job "${follower.title}" unlinked`) } }
    );
  }
  return { data: { jobId: job._id } };
}

/** The programming job was deleted: its Title 24 job keeps status and techs and becomes a normal job. */
async function clearLinkToDeletedLead(leadId, leadTitle, user) {
  const follower = await findFollower(leadId, '_id status');
  if (!follower) return;
  await Job.updateOne(
    { _id: follower._id },
    {
      $set: { followsJob: null },
      $push: { statusHistory: noteEntry(follower, user._id, `Linked job "${leadTitle}" was deleted; now a normal job`) },
    }
  );
}

module.exports = {
  findTitle24JobType,
  createFollowerFor,
  attachLinkInfo,
  followerGuard,
  startLock,
  checkFollowerAssignable,
  syncFollower,
  releaseFollowerOf,
  unlink,
  clearLinkToDeletedLead,
};
