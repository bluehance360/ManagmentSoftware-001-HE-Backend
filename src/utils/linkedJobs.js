// Pure rules for linked Title 24 jobs: a Title 24 job that follows a programming job.
// No DB, no Mongoose. See docs/superpowers/specs/2026-12-08-linked-title24-jobs-design.md.

const TITLE24_TYPE_KEY = 'title 24';
const NOT_STARTED_STATUSES = ['TENTATIVE', 'CONFIRMED', 'ASSIGNED'];

function idOf(value) {
  if (value == null) return null;
  if (typeof value === 'object' && value._id != null) return value._id;
  return value;
}

/** The Title 24 job's title: the name typed for it, or "<programming title> – Title 24". */
function followerTitleFor(title, customTitle) {
  const custom = typeof customTitle === 'string' ? customTitle.trim() : '';
  return custom || `${title} – Title 24`;
}

/** Linked to a programming job that isn't done yet. */
function isWaiting(job) {
  return Boolean(job && job.followsJob && !job.followReleasedAt);
}

function isNotStarted(job) {
  return Boolean(job && NOT_STARTED_STATUSES.includes(job.status));
}

/** The programming job an event on `job` belongs to: a return visit's original job, else the job itself. */
function leadIdOf(job) {
  if (job && job.jobVisitKind === 'RETURN' && job.parentJob) return idOf(job.parentJob);
  return idOf(job);
}

/**
 * The $set to apply to a follower when its programming job changes, or null for no change.
 * Only a waiting, not-started follower is ever changed.
 * `source` is the programming job (or, for 'date', the job whose date to copy).
 */
function followerSyncPlan(change, follower, source) {
  const known = ['confirm', 'assign', 'reassign', 'revertToConfirmed', 'revertToTentative', 'date'];
  if (!known.includes(change)) throw new Error(`Unknown linked-job change: ${change}`);
  if (!isWaiting(follower) || !isNotStarted(follower)) return null;

  switch (change) {
    case 'confirm':
      return follower.status === 'TENTATIVE' ? { status: 'CONFIRMED' } : null;
    case 'assign':
      return {
        status: 'ASSIGNED',
        assignedTechnician: idOf(source.assignedTechnician),
        secondaryAssignedTechnician: idOf(source.secondaryAssignedTechnician) || null,
        assignmentChecklist: source.assignmentChecklist,
      };
    case 'reassign':
      // Techs only: a return visit carries its own default checklist, which must not wipe the copied one.
      return {
        status: 'ASSIGNED',
        assignedTechnician: idOf(source.assignedTechnician),
        secondaryAssignedTechnician: idOf(source.secondaryAssignedTechnician) || null,
      };
    case 'revertToConfirmed':
      return follower.status === 'ASSIGNED'
        ? { status: 'CONFIRMED', assignedTechnician: null, secondaryAssignedTechnician: null }
        : null;
    case 'revertToTentative':
      return follower.status === 'CONFIRMED' ? { status: 'TENTATIVE' } : null;
    case 'date':
      // Its own end date stays, unless the new date would come after it.
      return follower.endDate && source.scheduledDate && follower.endDate < source.scheduledDate
        ? { scheduledDate: source.scheduledDate, endDate: null }
        : { scheduledDate: source.scheduledDate };
    default:
      return null;
  }
}

/**
 * When the "not completed 24 h after assignment" clock starts for `job`.
 * null while a linked Title 24 job is still waiting (no reminder);
 * for a released one, the later of assignment and release.
 */
function overdueClockStart(job, assignedAt) {
  if (!job || !job.followsJob) return assignedAt;
  if (!job.followReleasedAt) return null;
  const released = new Date(job.followReleasedAt);
  return released > assignedAt ? released : assignedAt;
}

/**
 * Sending an FSR signature link releases the Title 24 job only from the tech's Mark Completed flow,
 * i.e. while the job is in progress (office users can open the FSR at other times).
 */
function releasesOnSignatureLink(job) {
  return Boolean(job && job.status === 'IN_PROGRESS');
}

/**
 * The programming job's site info for its Title 24 job's detail view, or null.
 * Only for a viewer who can see the programming job itself, so the link never widens access.
 */
function leadSiteInfo(lead, viewerCanSeeLead) {
  if (!viewerCanSeeLead || !lead || typeof lead !== 'object' || !lead.title) return null;
  return {
    jobId: lead._id,
    siteInfoMode: lead.siteInfoMode === 'PDF' ? 'PDF' : 'TEXT',
    siteInfoText: lead.siteInfoText || '',
    documents: (lead.documents || []).filter((d) => d && d.isSiteInfo),
  };
}

/** Why the waiting Title 24 job can't take this primary tech (certification first, then availability), or null. */
function followerAssignRefusal({ followerTitle, techName, certError, unavailableReason }) {
  const who = techName || 'This technician';
  if (certError) return `${who} isn't certified for Title 24, which the linked job "${followerTitle}" needs.`;
  if (unavailableReason) {
    return `${who} is unavailable on the date of the linked job "${followerTitle}": ${unavailableReason}`;
  }
  return null;
}

/**
 * Why "delete both" can't remove the other job of the pair (billed jobs can't be deleted), or null.
 * `linkedLabel` names that job: 'Title 24 job' (from the programming job) or 'programming job'.
 */
function linkedDeleteRefusal(linkedJob, linkedLabel = 'Title 24 job') {
  if (!linkedJob || linkedJob.status !== 'BILLED') return null;
  const label = linkedLabel.charAt(0).toUpperCase() + linkedLabel.slice(1);
  return `${label} "${linkedJob.title}" is billed and can't be deleted. Delete only this job, or cancel.`;
}

module.exports = {
  TITLE24_TYPE_KEY,
  NOT_STARTED_STATUSES,
  followerTitleFor,
  isWaiting,
  isNotStarted,
  leadIdOf,
  followerSyncPlan,
  overdueClockStart,
  releasesOnSignatureLink,
  leadSiteInfo,
  followerAssignRefusal,
  linkedDeleteRefusal,
};
