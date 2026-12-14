const { ROLES, JOB_STATUS } = require('../config/constants');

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
  TECH_VISIBLE_STATUSES,
  canAccessJob,
  canDeleteJobDocument,
  fsrAttachmentsOf,
  formatRoleLabel,
  actorWithRole,
};
