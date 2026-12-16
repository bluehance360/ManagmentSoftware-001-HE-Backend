const { ROLES, JOB_STATUS } = require('../config/constants');
const { isTechnician } = require('./roles');

// Statuses at which an assigned technician can see a job.
const TECH_VISIBLE_STATUSES = [
  JOB_STATUS.ASSIGNED,
  JOB_STATUS.IN_PROGRESS,
  JOB_STATUS.COMPLETED,
  JOB_STATUS.BILLED,
  JOB_STATUS.PAID,
  JOB_STATUS.CLOSED,
];

/**
 * Whether `user` may see `job`. Admins / Office Managers see every job; a technician sees
 * jobs they are assigned to (primary or secondary) once assigned, plus return visits of a
 * parent job they were assigned to. `job.parentJob` must be populated with its technicians
 * for the return-visit rule to apply.
 */
function canAccessJob(user, job) {
  if (!job) return false;
  if ([ROLES.ADMIN, ROLES.OFFICE_MANAGER].includes(user.role)) return true;
  if (user.role !== ROLES.TECHNICIAN) return false;

  const userId = user._id.toString();
  const primaryTechId = job.assignedTechnician?._id || job.assignedTechnician;
  const secondaryTechId = job.secondaryAssignedTechnician?._id || job.secondaryAssignedTechnician;
  const selfAssigned =
    primaryTechId?.toString() === userId || secondaryTechId?.toString() === userId;

  if (selfAssigned && TECH_VISIBLE_STATUSES.includes(job.status)) return true;

  const extendedReturnStatuses = [
    JOB_STATUS.TENTATIVE,
    JOB_STATUS.CONFIRMED,
    ...TECH_VISIBLE_STATUSES,
  ];
  if (
    job.jobVisitKind === 'RETURN' &&
    job.parentJob &&
    extendedReturnStatuses.includes(job.status)
  ) {
    const parent = job.parentJob;
    const p1 = parent.assignedTechnician?._id || parent.assignedTechnician;
    const p2 = parent.secondaryAssignedTechnician?._id || parent.secondaryAssignedTechnician;
    const parentAssigned = p1?.toString() === userId || p2?.toString() === userId;
    if (parentAssigned) return true;
  }

  return false;
}

/**
 * Whether this user may add a receipt to `job`: they hold the Technician role and could see the
 * job as a technician (assigned to it, or to the parent of a return visit). An Admin + Technician
 * is judged as a technician here, so only jobs they work on - not every job an admin can open.
 * `job.parentJob` must be populated with its technicians for the return-visit rule.
 */
function canAddReceipt(user, job) {
  if (!user || !isTechnician(user)) return false;
  return canAccessJob({ _id: user._id, role: ROLES.TECHNICIAN }, job);
}

/**
 * Whether this user may delete a job document. A file attached to an FSR (`fsrJob`) can be removed
 * only by an admin or office manager (technicians attach those but can't remove them); any other
 * document only by whoever uploaded it.
 */
function canDeleteJobDocument(user, doc) {
  if (doc?.fsrJob) return [ROLES.ADMIN, ROLES.OFFICE_MANAGER].includes(user.role);
  const uploadedById = doc?.uploadedBy?._id || doc?.uploadedBy;
  return Boolean(uploadedById) && String(uploadedById) === String(user._id);
}

/** The files attached to a job's FSR (`fsrJob` is this job), newest first, as the FSR view lists them. */
function fsrAttachmentsOf(documents, jobId) {
  return (documents || [])
    .filter((doc) => doc?.fsrJob && String(doc.fsrJob) === String(jobId))
    .map((doc) => ({
      _id: doc._id,
      fileName: doc.fileName,
      contentType: doc.contentType,
      size: doc.size,
      note: doc.note || '',
      uploadedBy: doc.uploadedBy || null,
      uploadedAt: doc.uploadedAt || null,
    }))
    .sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0));
}

/**
 * How an uploaded file is filed. An FSR attachment is never office only or site info. Only the office
 * can file a document as office only (e.g. a purchase order), and that one is never site info either.
 */
function uploadedDocumentFlags(item, user) {
  const isFsrAttachment = item?.isFsrAttachment === true;
  const officeOnly =
    !isFsrAttachment && item?.officeOnly === true && [ROLES.ADMIN, ROLES.OFFICE_MANAGER].includes(user?.role);
  return { isFsrAttachment, officeOnly, isSiteInfo: !isFsrAttachment && !officeOnly && Boolean(item?.isSiteInfo) };
}

/**
 * Why a document can't be marked as site info, or null. Unmarking is always fine. The technician
 * sees marked files only on a job set to "Attach site info PDF"; typed site info shows instead.
 */
function siteInfoMarkError(job, doc, nextValue) {
  if (!nextValue) return null;
  if (doc?.officeOnly) return "An office-only document can't be site info";
  if (doc?.fsrJob) return "A file attached to the FSR can't be site info";
  if (job?.siteInfoMode !== 'PDF') {
    return 'This job uses typed site info. Turn on "Attach site info PDF" in Edit job first.';
  }
  return null;
}

/**
 * A response body as a technician may see it: every `documents` list in it, at any depth, without
 * office-only documents (e.g. purchase orders). Mongoose documents are turned into plain JSON first.
 */
function withoutOfficeOnlyDocuments(body) {
  if (body === undefined || body === null) return body;
  const plain = JSON.parse(JSON.stringify(body));
  const strip = (node) => {
    if (Array.isArray(node)) {
      node.forEach(strip);
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'documents' && Array.isArray(value)) {
        node[key] = value.filter((doc) => !doc?.officeOnly);
      }
      strip(node[key]);
    }
  };
  strip(plain);
  return plain;
}

function formatRoleLabel(role) {
  if (!role) return 'User';
  if (role === ROLES.OFFICE_MANAGER) return 'Office Manager';
  return role.charAt(0).toUpperCase() + role.slice(1).toLowerCase();
}

/** "Name (Role)" - how actors are named in notification messages. */
function actorWithRole(user) {
  return `${user.name} (${formatRoleLabel(user.role)})`;
}

module.exports = {
  siteInfoMarkError,
  TECH_VISIBLE_STATUSES,
  canAccessJob,
  canAddReceipt,
  canDeleteJobDocument,
  fsrAttachmentsOf,
  withoutOfficeOnlyDocuments,
  uploadedDocumentFlags,
  formatRoleLabel,
  actorWithRole,
};
