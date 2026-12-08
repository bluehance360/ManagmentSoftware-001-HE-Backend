const mongoose = require('mongoose');
const Customer = require('../models/Customer');
const FsrDocument = require('../models/FsrDocument');
const FsrSignatureRequest = require('../models/FsrSignatureRequest');
const Job = require('../models/Job');
const JobType = require('../models/JobType');
const { getIO } = require('../socket');
const { deleteFsrFolder } = require('./S3Service');
const { toLocalDateOnly } = require('../utils/dateOnly');
const {
  FSR_TEMPLATE,
  FSR_STATUS,
  FSR_ACTION,
  normalizeJobTypeKey,
  normalizeLevitonExternalLink,
  desiredFsrTemplateForJob,
  planFsrChange,
  withCustomerTemplate,
  withJobTypeProgramming,
  summarizePlans,
  nextLevitonLink,
  pastJobFsrOpensToTech,
  pastJobFsrOpenMessage,
} = require('./fsrRules');
const { createNotification } = require('./NotificationService');

const FSR_TEMPLATE_SOURCE = {
  AUTO: 'AUTO',
  MANUAL_OVERRIDE: 'MANUAL_OVERRIDE',
};

const FSR_TEMPLATE_LABELS = {
  [FSR_TEMPLATE.STANDARD]: 'Standard FSR',
  [FSR_TEMPLATE.WATTSTOPPER]: 'Wattstopper FSR',
  [FSR_TEMPLATE.LEVITON_EXTERNAL]: 'Leviton External FSR',
  [FSR_TEMPLATE.KORE]: 'Kore FSR',
};

const JOB_RULE_FIELDS = '_id title jobType customer status';

function buildFsrSummary(doc) {
  if (!doc) return null;
  return {
    _id: doc._id,
    templateKey: doc.templateKey,
    templateSource: doc.templateSource || FSR_TEMPLATE_SOURCE.AUTO,
    templateLabel: FSR_TEMPLATE_LABELS[doc.templateKey] || doc.templateKey,
    status: doc.status,
    technicianVisible: Boolean(doc.technicianVisible),
    submittedAt: doc.submittedAt || null,
    hasExternalLink: Boolean(doc.levitonExternalLink),
    levitonExternalLink: doc.levitonExternalLink || '',
  };
}

function setJobFsrSummary(job, summary) {
  if (!job) return;
  if (typeof job.set === 'function') {
    job.set('fsrSummary', summary, { strict: false });
    return;
  }
  job.fsrSummary = summary;
}

async function attachFsrSummariesToJobs(jobs) {
  const list = Array.isArray(jobs) ? jobs.filter(Boolean) : [];
  if (!list.length) return jobs;

  const jobIds = list
    .map((job) => String(job?._id || ''))
    .filter(Boolean);

  if (!jobIds.length) return jobs;

  const docs = await FsrDocument.find({ job: { $in: jobIds } })
    .select('job templateKey status technicianVisible submittedAt levitonExternalLink')
    .lean();

  const summaryByJobId = new Map(
    docs.map((doc) => [String(doc.job), buildFsrSummary(doc)])
  );

  list.forEach((job) => {
    setJobFsrSummary(job, summaryByJobId.get(String(job._id)) || null);
  });

  return jobs;
}

async function getFsrDocumentByJobId(jobId) {
  return FsrDocument.findOne({ job: jobId });
}

// ── FSR lifecycle: the customer-based rule (spec §6) and remove/reset (spec §8) ──

// No-op without a socket server (e.g. the cleanup script).
function emitSocketEvent(event, payload) {
  const io = getIO();
  if (!io) return;
  if (payload === undefined) io.emit(event);
  else io.emit(event, payload);
}

async function loadFsrRuleContext() {
  const [jobTypes, customers] = await Promise.all([
    JobType.find({}).select('normalizedName isProgramming').lean(),
    Customer.find({}).select('fsrTemplate').lean(),
  ]);
  const programmingByTypeKey = new Map();
  for (const type of jobTypes) {
    const key = normalizeJobTypeKey(type.normalizedName);
    if (key) programmingByTypeKey.set(key, Boolean(type.isProgramming));
  }
  const fsrTemplateByCustomerId = new Map(
    customers.map((customer) => [String(customer._id), customer.fsrTemplate])
  );
  return { programmingByTypeKey, fsrTemplateByCustomerId };
}

async function findJobsForCustomer(customerId) {
  return Job.find({ customer: customerId }).select(JOB_RULE_FIELDS).lean();
}

// Same matching as the job-type usage count in jobs.js (DELETE /job-types/:id).
async function findJobsForJobType(normalizedName) {
  return Job.find({
    $expr: { $eq: [{ $toLower: '$jobType' }, normalizedName] },
  })
    .select(JOB_RULE_FIELDS)
    .lean();
}

// fsrDoc entries are full Mongoose documents, so reset can save them.
async function planFsrForJobs(jobs, ctx) {
  const list = (Array.isArray(jobs) ? jobs : []).filter((job) => job && job._id);
  if (!list.length) return [];
  const docs = await FsrDocument.find({ job: { $in: list.map((job) => job._id) } });
  const docByJobId = new Map(docs.map((doc) => [String(doc.job), doc]));
  return list.map((job) => {
    const fsrDoc = docByJobId.get(String(job._id)) || null;
    const plan = planFsrChange(fsrDoc, desiredFsrTemplateForJob(job, ctx));
    return { job, fsrDoc, plan };
  });
}

// A doc read as not submitted is only written while it is still not submitted: a tech
// may submit between the read and the write, and that submission must survive.
// A caller that read a SUBMITTED doc (the manager reset on FSR Docs) gets no extra filter.
function notSubmittedSinceReadFilter(fsrDoc) {
  return fsrDoc.status === FSR_STATUS.SUBMITTED ? null : { status: { $ne: FSR_STATUS.SUBMITTED } };
}

function isStaleWriteError(error) {
  return (
    error instanceof mongoose.Error.DocumentNotFoundError ||
    error instanceof mongoose.Error.VersionError
  );
}

// Returns false when the stored doc no longer matches (submitted or deleted meanwhile).
async function saveUnlessChangedSinceRead(fsrDoc, filter) {
  fsrDoc.$where = filter;
  try {
    await fsrDoc.save();
    return true;
  } catch (error) {
    if (isStaleWriteError(error)) return false;
    throw error;
  } finally {
    fsrDoc.$where = null;
  }
}

// Deletes the FSR's signature-request records and every S3 file under jobs/<jobId>/fsr/.
// Call it after the database change: S3 failures are logged, never thrown.
async function deleteFsrDocumentArtifacts({ _id, job } = {}) {
  if (_id) {
    await FsrSignatureRequest.deleteMany({ fsrDocument: _id });
  }
  if (!job) return;
  try {
    await deleteFsrFolder(job);
  } catch (error) {
    console.error(`[FSR] failed to delete S3 files for job ${job}:`, error.message);
  }
}

async function createFsrDocument(job, templateKey, { levitonExternalLink } = {}) {
  return FsrDocument.findOneAndUpdate(
    { job: job._id },
    {
      $setOnInsert: {
        job: job._id,
        templateKey,
        templateSource: FSR_TEMPLATE_SOURCE.AUTO,
        status: FSR_STATUS.NOT_STARTED,
        technicianVisible: false,
        levitonExternalLink: nextLevitonLink({
          currentLink: '',
          templateKey,
          providedLink: levitonExternalLink,
        }),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

// fsrDoc must be a Mongoose document. Returns the saved doc, or null when the stored
// FSR was submitted (or deleted) after fsrDoc was read; nothing is changed then.
async function resetFsrDocument(fsrDoc, templateKey, { levitonExternalLink } = {}) {
  const filter = notSubmittedSinceReadFilter(fsrDoc);
  fsrDoc.levitonExternalLink = nextLevitonLink({
    currentLink: fsrDoc.levitonExternalLink,
    templateKey,
    providedLink: levitonExternalLink,
  });
  fsrDoc.templateKey = templateKey;
  fsrDoc.templateSource = FSR_TEMPLATE_SOURCE.AUTO;
  fsrDoc.status = FSR_STATUS.NOT_STARTED;
  fsrDoc.submissionData = undefined;
  fsrDoc.draftSignatures = {};
  fsrDoc.jobSnapshot = undefined;
  fsrDoc.assets = [];
  fsrDoc.submittedBy = null;
  fsrDoc.submittedAt = null;
  fsrDoc.seenBy = [];
  fsrDoc.resetAt = new Date();
  // technicianVisible / technicianVisibleAt are kept as they are.

  if (!(await saveUnlessChangedSinceRead(fsrDoc, filter))) return null;
  await deleteFsrDocumentArtifacts({ _id: fsrDoc._id, job: fsrDoc.job });
  emitSocketEvent('fsr:changed', { jobId: String(fsrDoc.job), change: 'reset', templateKey });
  return fsrDoc;
}

// Returns false when the stored FSR was submitted (or already deleted) after fsrDoc was read.
async function removeFsrDocument(fsrDoc) {
  const { deletedCount } = await FsrDocument.deleteOne({
    _id: fsrDoc._id,
    ...notSubmittedSinceReadFilter(fsrDoc),
  });
  if (!deletedCount) return false;
  await deleteFsrDocumentArtifacts({ _id: fsrDoc._id, job: fsrDoc.job });
  emitSocketEvent('fsr:changed', { jobId: String(fsrDoc.job), change: 'removed' });
  return true;
}

// Only create, reset and remove write anything. SUBMITTED docs never reach this point
// with one of those actions (the planner returns none / keep_submitted for them).
// Returns { changed, fsrDoc } with the job's FSR afterwards.
async function applyFsrPlan({ job, fsrDoc, plan }, { levitonExternalLink } = {}) {
  let changed = false;
  let result = fsrDoc;
  if (plan.action === FSR_ACTION.CREATE) {
    result = await createFsrDocument(job, plan.toTemplate, { levitonExternalLink });
    changed = true;
  } else if (plan.action === FSR_ACTION.RESET) {
    result = await resetFsrDocument(fsrDoc, plan.toTemplate, { levitonExternalLink });
    changed = Boolean(result);
  } else if (plan.action === FSR_ACTION.REMOVE) {
    changed = await removeFsrDocument(fsrDoc);
    result = null;
  } else {
    return { changed, fsrDoc };
  }
  if (!changed) {
    console.warn(`[FSR] skipped ${plan.action} for job ${job._id}: the FSR changed meanwhile`);
    result = await FsrDocument.findOne({ job: job._id });
  }
  return { changed, fsrDoc: result };
}

// Plans every job against one rule context. Applies the plans unless dryRun (a dry run
// writes nothing: no database writes, no S3 calls, no socket events).
// Emits one jobs:updated when something changed. Never sends notifications.
async function syncFsrForJobs(jobs, { dryRun = false, ctx } = {}) {
  const ruleCtx = ctx || (await loadFsrRuleContext());
  const entries = await planFsrForJobs(jobs, ruleCtx);
  const summary = summarizePlans(
    entries.map(({ job, plan }) => ({ action: plan.action, jobStatus: job.status }))
  );
  if (dryRun) return { entries, summary };

  let changed = false;
  try {
    for (const entry of entries) {
      const result = await applyFsrPlan(entry);
      if (result.changed) changed = true;
    }
  } finally {
    if (changed) emitSocketEvent('jobs:updated');
  }
  return { entries, summary };
}

// One job (create, return job, edit). Returns the job's FSR afterwards, or null.
// Emits no jobs:updated: the calling route broadcasts its own.
async function syncFsrForJob(job, { levitonExternalLink } = {}) {
  if (!job?._id) return null;
  const ctx = await loadFsrRuleContext();
  const [entry] = await planFsrForJobs([job], ctx);
  const { fsrDoc, plan } = entry;

  // Same form as wanted: a job edit may still update the Leviton link of an open FSR.
  if (
    plan.action === FSR_ACTION.NONE &&
    fsrDoc &&
    fsrDoc.status !== FSR_STATUS.SUBMITTED &&
    fsrDoc.templateKey === FSR_TEMPLATE.LEVITON_EXTERNAL &&
    levitonExternalLink !== undefined
  ) {
    const link = nextLevitonLink({
      currentLink: fsrDoc.levitonExternalLink,
      templateKey: fsrDoc.templateKey,
      providedLink: levitonExternalLink,
    });
    if (link !== (fsrDoc.levitonExternalLink || '')) {
      fsrDoc.levitonExternalLink = link;
      await fsrDoc.save();
    }
    return fsrDoc;
  }

  const { fsrDoc: result } = await applyFsrPlan(entry, { levitonExternalLink });
  return result || null;
}

/**
 * Past jobs: open the FSR to the assigned technician (the job stays Completed) and tell them.
 * Run when a past job is recorded or edited, and by the scheduler (which also catches past jobs
 * recorded before this existed, and FSRs re-created later). Each FSR is opened atomically, so two
 * runs never notify twice. Returns how many FSRs were opened.
 */
async function openPastJobFsrsToTechs({ jobId } = {}) {
  const filter = { technicianVisible: { $ne: true }, status: { $ne: FSR_STATUS.SUBMITTED } };
  if (jobId) filter.job = jobId;
  const fsrDocs = await FsrDocument.find(filter)
    .select('_id job')
    .populate('job', '_id title status isPastJob assignedTechnician secondaryAssignedTechnician')
    .lean();

  let opened = 0;
  for (const fsrDoc of fsrDocs) {
    const job = fsrDoc.job;
    if (!pastJobFsrOpensToTech(job)) continue;
    const unlocked = await FsrDocument.findOneAndUpdate(
      { _id: fsrDoc._id, technicianVisible: { $ne: true }, status: { $ne: FSR_STATUS.SUBMITTED } },
      { $set: { technicianVisible: true, technicianVisibleAt: new Date() } },
      { new: true }
    );
    if (!unlocked) continue;
    opened += 1;
    await createNotification({
      type: 'JOB_FSR_PAST_JOB_OPEN',
      message: pastJobFsrOpenMessage(job),
      jobId: job._id,
      recipientIds: [job.assignedTechnician, job.secondaryAssignedTechnician].filter(Boolean),
    });
  }
  return opened;
}

async function previewFsrForCustomer(customerId, fsrTemplate) {
  const [jobs, ctx] = await Promise.all([findJobsForCustomer(customerId), loadFsrRuleContext()]);
  const { summary } = await syncFsrForJobs(jobs, {
    dryRun: true,
    ctx: withCustomerTemplate(ctx, customerId, fsrTemplate),
  });
  return summary;
}

// opts: { isProgramming: boolean } or { remove: true } (job type deleted).
// Returns null when the job type does not exist.
async function previewFsrForJobType(jobTypeId, { isProgramming, remove = false } = {}) {
  if (!remove && typeof isProgramming !== 'boolean') {
    throw new TypeError('previewFsrForJobType needs { isProgramming: boolean } or { remove: true }');
  }
  const type = await JobType.findById(jobTypeId).select('normalizedName').lean();
  if (!type) return null;
  const [jobs, ctx] = await Promise.all([
    findJobsForJobType(type.normalizedName),
    loadFsrRuleContext(),
  ]);
  const typeKey = normalizeJobTypeKey(type.normalizedName);
  const { summary } = await syncFsrForJobs(jobs, {
    dryRun: true,
    ctx: withJobTypeProgramming(ctx, typeKey, remove ? null : isProgramming),
  });
  return summary;
}

function extractJobAddress(job) {
  if (typeof job?.address === 'string') return job.address.trim();
  if (job?.address && typeof job.address === 'object') {
    return [
      job.address.street,
      job.address.city,
      job.address.state,
      job.address.zip,
    ]
      .filter(Boolean)
      .join(', ')
      .trim();
  }
  return String(job?.customer?.address || '').trim();
}

function buildJobSnapshot(job) {
  return {
    projectName: String(job?.title || '').trim(),
    siteAddress: extractJobAddress(job),
    date: toLocalDateOnly(),
    technicianName: String(job?.assignedTechnician?.name || '').trim(),
    secondaryTechnicianName: String(job?.secondaryAssignedTechnician?.name || '').trim(),
    companyName: String(job?.companyName || '').trim(),
    customerName: String(job?.customer?.name || job?.customerName || '').trim(),
  };
}

function formatFsrDocument(doc) {
  if (!doc) return null;
  const plain = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  plain.templateLabel = FSR_TEMPLATE_LABELS[plain.templateKey] || plain.templateKey;
  plain.summary = buildFsrSummary(plain);
  return plain;
}

module.exports = {
  FSR_TEMPLATE,
  FSR_STATUS,
  FSR_TEMPLATE_SOURCE,
  FSR_TEMPLATE_LABELS,
  normalizeLevitonExternalLink,
  buildFsrSummary,
  attachFsrSummariesToJobs,
  getFsrDocumentByJobId,
  buildJobSnapshot,
  formatFsrDocument,
  loadFsrRuleContext,
  findJobsForCustomer,
  findJobsForJobType,
  planFsrForJobs,
  syncFsrForJobs,
  syncFsrForJob,
  createFsrDocument,
  resetFsrDocument,
  removeFsrDocument,
  deleteFsrDocumentArtifacts,
  previewFsrForCustomer,
  previewFsrForJobType,
  openPastJobFsrsToTechs,
};
