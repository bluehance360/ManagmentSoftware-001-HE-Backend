/**
 * JobService - hardened job lifecycle operations.
 *
 * Every status transition uses findOneAndUpdate with the current status
 * in the filter. If the document's status changed between the time the
 * client read it and the time this update runs, the filter won't match
 * and we return null → "conflict / stale" error.
 *
 * This eliminates the classic find-then-save race condition.
 */

const mongoose = require('mongoose');
const Job = require('../models/Job');
const User = require('../models/User');
const Customer = require('../models/Customer');
const JobType = require('../models/JobType');
const TechTimeout = require('../models/TechTimeout');
const { ROLES, JOB_STATUS, STATUS_TRANSITIONS, TIMEOUT_REQUEST_STATUS } = require('../config/constants');
const { isTechnician } = require('../utils/roles');
const {
  normalizeDateOnly,
  toLocalDateOnly,
  dateOnlyToLocalNoon,
  formatDateOnly,
  laDateOnly,
} = require('../utils/dateOnly');
const { getFsrDocumentByJobId, FSR_STATUS } = require('./FsrService');
const {
  incompleteLocksWork,
  incompleteMoveError,
  incompleteBilledFrom,
  jobDateSpan,
  timeOffReason,
} = require('../utils/jobEndDate');
const { billedOnInvoiceNote } = require('../utils/combinedInvoice');

/**
 * Look up the JobType doc matching a job's stored jobType name (case-insensitive).
 * Returns null if not found in the JobType collection (e.g. legacy free-text type).
 */
async function findJobTypeByName(jobTypeName) {
  if (!jobTypeName || typeof jobTypeName !== 'string') return null;
  const normalized = jobTypeName.trim().toLowerCase();
  if (!normalized) return null;
  return JobType.findOne({ normalizedName: normalized }).lean();
}

/**
 * If the job's type requires certification, ensure each listed technician id is certified.
 * Used for primary assignment only; secondary does not require certification for the job type.
 * Returns an error string if any technician is missing the cert, otherwise null.
 */
async function ensureTechCertifiedForJobType(jobTypeName, technicianIds) {
  const ids = (technicianIds || []).filter(Boolean);
  if (!ids.length) return null;
  const type = await findJobTypeByName(jobTypeName);
  if (!type || !type.certificationRequired) return null;

  const techs = await User.find({ _id: { $in: ids } })
    .select('name certificates')
    .lean();
  for (const tech of techs) {
    const hasCert = (tech.certificates || []).some(
      (c) => c.jobTypeId?.toString() === type._id.toString()
    );
    if (!hasCert) {
      return `Technician ${tech.name} is not certified for ${type.name}`;
    }
  }
  return null;
}

/**
 * Check if a technician is unavailable for a job's days.
 * Techs can hold any number of jobs at once; only approved time-off on any day
 * from the job's scheduled date through its end date makes them unavailable.
 * Returns a reason string if unavailable, or null if available.
 */
async function checkTechAvailability(technicianId, scheduledDate, endDate) {
  const today = toLocalDateOnly();
  const span = jobDateSpan(scheduledDate, endDate) || { from: today, to: today };

  const timeout = await TechTimeout.findOne({
    technician: technicianId,
    $or: [
      { status: TIMEOUT_REQUEST_STATUS.APPROVED },
      { status: { $exists: false } },
    ],
    startDate: { $lte: span.to },
    endDate: { $gte: span.from },
  }).lean();

  if (timeout) {
    return timeOffReason(timeout, span);
  }

  return null;
}

/**
 * Why a job's dates can't move to scheduledDate..endDate (or a return visit with its techs can't be
 * set on them): one of its assigned techs has approved time-off on any of those days.
 * Returns the message, ending with `hint`, or null.
 */
async function assignedTechsTimeOffError(
  job,
  scheduledDate,
  endDate,
  hint = 'Pick other dates or reassign the job first.'
) {
  const techs = [
    { id: job.assignedTechnician?._id || job.assignedTechnician, label: 'Technician' },
    { id: job.secondaryAssignedTechnician?._id || job.secondaryAssignedTechnician, label: 'Secondary technician' },
  ].filter((tech) => tech.id);
  const span = jobDateSpan(scheduledDate, endDate);
  const onDates = span && span.to > span.from ? 'on these dates' : 'on this date';
  for (const { id, label } of techs) {
    const reason = await checkTechAvailability(id, scheduledDate, endDate);
    if (reason) {
      const tech = await User.findById(id).select('name').lean();
      return `${label} ${tech?.name || ''} is unavailable ${onDates}: ${reason}. ${hint}`;
    }
  }
  return null;
}

// ── helpers ──────────────────────────────────────────────────────────

const POPULATE_FIELDS = [
  { path: 'assignedTechnician', select: 'name email calendarColor' },
  { path: 'secondaryAssignedTechnician', select: 'name email' },
  { path: 'createdBy', select: 'name email' },
  { path: 'statusHistory.changedBy', select: 'name email role' },
  { path: 'statusHistory.technician', select: 'name email' },
  { path: 'documents.uploadedBy', select: 'name email role' },
  { path: 'customer', select: 'name phone email address firstPageRequired combinedInvoice isInternal' },
  {
    path: 'parentJob',
    select: 'title scheduledDate status assignedTechnician secondaryAssignedTechnician',
    populate: [
      { path: 'assignedTechnician', select: 'name email' },
      { path: 'secondaryAssignedTechnician', select: 'name email' },
    ],
  },
];

/**
 * Validate whether role + currentStatus → newStatus is legal.
 * Pure function - no DB calls.
 */
function validateTransition(currentStatus, newStatus, role) {
  if (currentStatus === newStatus) {
    return 'Job is already in this status';
  }

  const allowed = STATUS_TRANSITIONS[currentStatus];
  if (!allowed || !(newStatus in allowed)) {
    const valid = allowed ? Object.keys(allowed) : [];
    return `Invalid transition from ${currentStatus} to ${newStatus}. Valid: ${valid.length ? valid.join(', ') : 'none (terminal state)'}`;
  }

  if (!allowed[newStatus].includes(role)) {
    return `Role ${role} cannot move job from ${currentStatus} to ${newStatus}. Allowed: ${allowed[newStatus].join(', ')}`;
  }

  return null; // no error
}

// ── public API ───────────────────────────────────────────────────────

/**
 * Create a new job. Only ADMIN.
 */
async function createJob(data, userId) {
  const normalizedScheduledDate = normalizeDateOnly(data.scheduledDate);
  const normalizedEndDate = normalizeDateOnly(data.endDate);
  const isPastJob = data.isPastJob === true;
  const jobData = {
    title: data.title,
    description: data.description,
    scheduledDate: normalizedScheduledDate,
    // Optional. On a past job that took several days, the day it was completed.
    endDate: normalizedEndDate || undefined,
    jobType: typeof data.jobType === 'string' ? data.jobType.trim() : undefined,
    programmingSubtype:
      typeof data.programmingSubtype === 'string'
        ? data.programmingSubtype.trim()
        : undefined,
    estimatedCost: data.estimatedCost,
    notes: data.notes,
    createdBy: userId,
    status: JOB_STATUS.TENTATIVE,
    statusSeenBy: [userId],
    statusHistory: [
      {
        fromStatus: null,
        toStatus: JOB_STATUS.TENTATIVE,
        changedBy: userId,
        notes: 'Job created',
      },
    ],
  };

  // New flow: customer reference + optional companyName
  if (data.customerId) {
    jobData.customer = data.customerId;
  }
  if (data.companyName) {
    jobData.companyName = data.companyName;
  }
  // Job-site info (text or PDF mode)
  if (data.siteInfoMode === 'PDF' || data.siteInfoMode === 'TEXT') {
    jobData.siteInfoMode = data.siteInfoMode;
  }
  if (typeof data.siteInfoText === 'string') {
    jobData.siteInfoText = data.siteInfoText.trim();
  }
  // Legacy fields (backward compat for old jobs)
  if (data.customerName) jobData.customerName = data.customerName;
  if (data.customerPhone) jobData.customerPhone = data.customerPhone;
  if (data.customerEmail) jobData.customerEmail = data.customerEmail;
  if (data.address) jobData.address = data.address;

  // Past job: recorded after the fact, so it skips the pipeline and lands on COMPLETED.
  // The history entry keeps the real entry time; completedAt carries the backdated day:
  // its last day (the end date, else its only date).
  if (isPastJob) {
    const completedOn = jobDateSpan(normalizedScheduledDate, normalizedEndDate)?.to;
    jobData.isPastJob = true;
    jobData.status = JOB_STATUS.COMPLETED;
    jobData.assignedTechnician = data.technicianId;
    jobData.completedAt = dateOnlyToLocalNoon(completedOn);
    jobData.statusHistory = [
      {
        fromStatus: null,
        toStatus: JOB_STATUS.COMPLETED,
        changedBy: userId,
        technician: data.technicianId,
        notes: `Recorded as past job - completed on ${formatDateOnly(completedOn)}`,
      },
    ];
  }

  const job = await Job.create(jobData);

  return Job.populate(job, POPULATE_FIELDS);
}

/**
 * Transition job status atomically.
 *
 * The key trick: the filter includes { status: currentStatus }.
 * If another request already changed the status, the filter won't
 * match, findOneAndUpdate returns null, and we know there was a
 * race / stale read.
 */
/**
 * `invoiceNumber` (normalized) is recorded when billing; its note goes in the status history.
 * `noCharge` + `noChargeReason`: the "No Charge" outcome (skips Billed/Paid) for work we won't
 * invoice for, e.g. a rework visit to fix our own error. Straight from Completed, or - same as
 * billing - straight from Assigned / In Progress once the job is locked Incomplete.
 */
async function transitionStatus(jobId, newStatus, user, notes, { invoiceNumber = '', noCharge = false, noChargeReason = '' } = {}) {
  // 1) Read current job to validate business rules
  const job = await Job.findById(jobId);
  if (!job) return { error: 'Job not found', status: 404 };

  const currentStatus = job.status;

  // 2a) Incomplete (end date passed): never started or completed late. The office bills it, or
  //     closes it out with no charge, straight from Assigned / In Progress instead, once the FSR
  //     is submitted.
  const lockedIncomplete = incompleteLocksWork(job, laDateOnly());

  const closingWithNoCharge =
    newStatus === JOB_STATUS.CLOSED && (currentStatus === JOB_STATUS.COMPLETED || lockedIncomplete);
  if (closingWithNoCharge && !noCharge) {
    return { error: 'A job can only move straight to Closed as a No Charge outcome', status: 400 };
  }
  if (closingWithNoCharge && !noChargeReason.trim()) {
    return { error: 'A reason is required to close a job with no charge', status: 400 };
  }

  const billingIncomplete = lockedIncomplete && newStatus === JOB_STATUS.BILLED;
  const closingIncompleteWithNoCharge = lockedIncomplete && closingWithNoCharge;
  if (lockedIncomplete) {
    const moveError = incompleteMoveError(job, newStatus);
    if (moveError) return { error: moveError, status: 400 };
  }
  if (billingIncomplete || closingIncompleteWithNoCharge) {
    if (![ROLES.ADMIN, ROLES.OFFICE_MANAGER].includes(user.role)) {
      return { error: 'Only an admin or office manager can close out an Incomplete job', status: 403 };
    }
    const fsrDoc = await getFsrDocumentByJobId(jobId);
    if (fsrDoc && fsrDoc.status !== FSR_STATUS.SUBMITTED) {
      return {
        error: billingIncomplete
          ? 'The FSR must be submitted before this Incomplete job can be marked as billed.'
          : 'The FSR must be submitted before this Incomplete job can be closed with no charge.',
        status: 400,
      };
    }
  }

  // 2) Validate transition + role
  const err = (billingIncomplete || closingIncompleteWithNoCharge) ? null : validateTransition(currentStatus, newStatus, user.role);
  if (err) return { error: err, status: 400 };

  // 2b2) Incomplete / Return: cannot start work while request is pending or approved (OK again after REJECTED / cleared)
  if (currentStatus === JOB_STATUS.ASSIGNED && newStatus === JOB_STATUS.IN_PROGRESS) {
    const irs = job.incompleteReturnRequest?.status;
    if (irs === 'PENDING' || irs === 'APPROVED') {
      return {
        error:
          'Start work is disabled while an Incomplete / Return request is pending or approved. It becomes available again if that request is rejected.',
        status: 400,
      };
    }
  }

  // 2c) Our-issue path: cannot complete until Admin/Manager approves
  if (currentStatus === JOB_STATUS.IN_PROGRESS && newStatus === JOB_STATUS.COMPLETED) {
    const ow = job.returnWorkflow?.ourIssue;
    if (ow?.techRequestedAdminContact && ow.reviewStatus !== 'APPROVED') {
      return {
        error:
          'This job is flagged for an internal (our) issue review. An Admin or Office Manager must approve before it can be marked completed.',
        status: 400,
      };
    }
  }

  if (currentStatus === JOB_STATUS.IN_PROGRESS && newStatus === JOB_STATUS.COMPLETED) {
    const fsrDoc = await getFsrDocumentByJobId(jobId);
    if (fsrDoc && fsrDoc.status !== FSR_STATUS.SUBMITTED) {
      return {
        error: 'FSR must be submitted before this job can be marked completed.',
        status: 400,
      };
    }
  }

  // 3) Technician must be the one assigned
  if (user.role === ROLES.TECHNICIAN) {
    const isPrimary = job.assignedTechnician?.toString() === user._id.toString();
    const isSecondary = job.secondaryAssignedTechnician?.toString() === user._id.toString();
    if (!isPrimary && !isSecondary) {
      return { error: 'You are not assigned to this job', status: 403 };
    }
  }

  // 4) Build atomic update
  const $set = { status: newStatus };
  if (newStatus === JOB_STATUS.COMPLETED) $set.completedAt = new Date();
  const billedInvoiceNumber = newStatus === JOB_STATUS.BILLED ? invoiceNumber : '';
  if (newStatus === JOB_STATUS.BILLED) {
    $set.billedAt = new Date();
    $set.invoiceNumber = billedInvoiceNumber;
  }
  if (closingWithNoCharge) {
    $set.noCharge = true;
    $set.noChargeReason = noChargeReason.trim();
    $set.noChargeAt = new Date();
  }
  // Closed out late: record it as Incomplete for good (the scheduler may not have yet).
  if ((billingIncomplete || closingIncompleteWithNoCharge) && !job.incompleteAt) $set.incompleteAt = new Date();

  const historyEntry = {
    _id: new mongoose.Types.ObjectId(),
    fromStatus: currentStatus,
    toStatus: newStatus,
    changedBy: user._id,
    changedAt: new Date(),
    notes:
      (closingWithNoCharge && `No charge - ${noChargeReason.trim()}`) ||
      billedOnInvoiceNote(billedInvoiceNumber, notes) ||
      `Status changed from ${currentStatus} to ${newStatus}`,
  };

  // 5) Atomic update - status in filter prevents race condition
  const updated = await Job.findOneAndUpdate(
    { _id: jobId, status: currentStatus },
    {
      $set,
      $push: { statusHistory: historyEntry },
    },
    { new: true }
  ).populate(POPULATE_FIELDS);

  if (!updated) {
    return {
      error: 'Conflict: job status was changed by another request. Please refresh and retry.',
      status: 409,
    };
  }

  return { data: updated };
}

/**
 * Assign a technician (CONFIRMED → ASSIGNED) atomically.
 * Notes are required so the manager provides assignment instructions.
 */
async function assignTechnician(
  jobId,
  technicianId,
  user,
  notes,
  assignmentChecklist = {},
  secondaryTechnicianId = null,
  assignmentDocumentRequirements = []
) {
  const jobForSchedule = await Job.findById(jobId).select('scheduledDate endDate jobType customer').lean();
  if (!jobForSchedule) return { error: 'Job not found', status: 404 };

  // 1) Verify technician exists and has correct role
  const technician = await User.findById(technicianId);
  if (!technician) return { error: 'Technician not found', status: 404 };
  if (!isTechnician(technician)) {
    return { error: 'User is not a technician', status: 400 };
  }
  let secondaryTechnician = null;
  if (secondaryTechnicianId) {
    if (secondaryTechnicianId.toString() === technicianId.toString()) {
      return { error: 'Primary and secondary technicians must be different', status: 400 };
    }
    secondaryTechnician = await User.findById(secondaryTechnicianId);
    if (!secondaryTechnician) return { error: 'Secondary technician not found', status: 404 };
    if (!isTechnician(secondaryTechnician)) {
      return { error: 'Secondary user is not a technician', status: 400 };
    }
  }

  // 2) Notes are required when assigning
  if (!notes || !notes.trim()) {
    return { error: 'Notes / instructions are required when assigning a technician', status: 400 };
  }

  // 2b) Validate transition
  const err = validateTransition(JOB_STATUS.CONFIRMED, JOB_STATUS.ASSIGNED, user.role);
  if (err) return { error: err, status: 400 };

  // 2c) Check technician availability: blocks only if the tech has approved
  //     time-off on any of the job's days (multiple jobs per tech are fine).
  const unavailReason = await checkTechAvailability(
    technicianId,
    jobForSchedule.scheduledDate,
    jobForSchedule.endDate
  );
  if (unavailReason) {
    return {
      error: `Technician ${technician.name} is unavailable: ${unavailReason}`,
      status: 400,
    };
  }
  if (secondaryTechnicianId) {
    const secondaryUnavailReason = await checkTechAvailability(
      secondaryTechnicianId,
      jobForSchedule.scheduledDate,
      jobForSchedule.endDate
    );
    if (secondaryUnavailReason) {
      return {
        error: `Secondary technician ${secondaryTechnician.name} is unavailable: ${secondaryUnavailReason}`,
        status: 400,
      };
    }
  }

  // 2d) If the job type requires certification, only the primary must be certified.
  const certError = await ensureTechCertifiedForJobType(jobForSchedule.jobType, [technicianId]);
  if (certError) return { error: certError, status: 400 };

  // 2e) Customer may require first page on file before assignment
  if (jobForSchedule?.customer) {
    const cust = await Customer.findById(jobForSchedule.customer).select('firstPageRequired').lean();
    if (cust?.firstPageRequired && !Boolean(assignmentChecklist?.firstPageReceived)) {
      return {
        error:
          'This customer requires first page on file - check "First page received" on the assignment checklist before assigning.',
        status: 400,
      };
    }
  }

  // 3) Atomic: only matches if status is still CONFIRMED
  const checklist = {
    firstPageReceived: Boolean(assignmentChecklist?.firstPageReceived),
    printsDrawingsReceived: Boolean(assignmentChecklist?.printsDrawingsReceived),
    siteContactInfoReceived: Boolean(assignmentChecklist?.siteContactInfoReceived),
  };

  const normalizedAssignmentRequirements = Array.isArray(assignmentDocumentRequirements)
    ? assignmentDocumentRequirements.map((row) => ({
        key: String(row?.key || '').trim(),
        label: String(row?.label || '').trim(),
        checked: Boolean(row?.checked),
        textValue: String(row?.textValue || '').trim(),
        document: row?.document?.key
          ? {
              key: String(row.document.key).trim(),
              fileName: String(row.document.fileName || '').trim(),
              contentType: String(row.document.contentType || 'application/octet-stream').trim(),
              size: Number(row.document.size || 0),
              uploadedBy: row.document.uploadedBy || null,
              uploadedAt: row.document.uploadedAt || null,
            }
          : null,
      }))
    : [];
  const missingDoc = normalizedAssignmentRequirements.find(
    (row) => row.checked && (!row.document || !row.document.key) && !row.textValue
  );
  if (missingDoc) {
    return {
      error: `Provide document or text for "${missingDoc.label}" before assigning`,
      status: 400,
    };
  }

  const historyEntry = {
    _id: new mongoose.Types.ObjectId(),
    fromStatus: JOB_STATUS.CONFIRMED,
    toStatus: JOB_STATUS.ASSIGNED,
    changedBy: user._id,
    technician: technicianId,
    changedAt: new Date(),
    notes: notes || `Assigned to ${technician.name}`,
    assignmentChecklist: checklist,
  };

  const updated = await Job.findOneAndUpdate(
    { _id: jobId, status: JOB_STATUS.CONFIRMED },
    {
      $set: {
        status: JOB_STATUS.ASSIGNED,
        assignedTechnician: technicianId,
        secondaryAssignedTechnician: secondaryTechnicianId || null,
        assignmentChecklist: checklist,
        assignmentDocumentRequirements: normalizedAssignmentRequirements,
      },
      $push: { statusHistory: historyEntry },
    },
    { new: true }
  ).populate(POPULATE_FIELDS);

  if (!updated) {
    // Figure out why it didn't match
    const current = await Job.findById(jobId).select('status').lean();
    if (!current) return { error: 'Job not found', status: 404 };
    return {
      error: `Job must be CONFIRMED to assign. Current status: ${current.status}`,
      status: 400,
    };
  }

  return { data: updated };
}

/**
 * Update non-status fields on a job.
 */
async function updateJobDetails(jobId, data, { isPastJob = false, completedOn = null } = {}) {
  // Strip status-related fields - never allow status changes through this path
  const {
    status,
    statusHistory,
    assignedTechnician,
    createdBy,
    isPastJob: _isPastJob,
    completedAt,
    ...safeData
  } = data;
  if (safeData.scheduledDate !== undefined) {
    safeData.scheduledDate = normalizeDateOnly(safeData.scheduledDate);
  }
  // A past job was completed on its last day (`completedOn`): keep completedAt in sync with its dates.
  if (isPastJob && completedOn) {
    safeData.completedAt = dateOnlyToLocalNoon(completedOn);
  }
  if (safeData.endDate !== undefined) {
    safeData.endDate = normalizeDateOnly(safeData.endDate); // '' / null → null clears it
  }
  if (safeData.jobType !== undefined) {
    safeData.jobType = typeof safeData.jobType === 'string' ? safeData.jobType.trim() : safeData.jobType;
  }

  const job = await Job.findByIdAndUpdate(jobId, safeData, {
    new: true,
    runValidators: true,
  }).populate(POPULATE_FIELDS);

  if (!job) return { error: 'Job not found', status: 404 };
  return { data: job };
}

/**
 * Revert a job's status one step backward in the pipeline.
 * Only ADMIN / OFFICE_MANAGER may do this.
 * If reverting FROM ASSIGNED, the technician assignment is also cleared.
 */
const STATUS_ORDER = [
  JOB_STATUS.TENTATIVE,
  JOB_STATUS.CONFIRMED,
  JOB_STATUS.ASSIGNED,
  JOB_STATUS.IN_PROGRESS,
  JOB_STATUS.COMPLETED,
  JOB_STATUS.BILLED,
  JOB_STATUS.PAID,
  JOB_STATUS.CLOSED,
];

async function revertStatus(jobId, user) {
  const job = await Job.findById(jobId).lean();
  if (!job) return { error: 'Job not found', status: 404 };

  const currentIdx = STATUS_ORDER.indexOf(job.status);
  if (currentIdx <= 0) {
    return { error: 'Cannot revert - job is already at the initial status', status: 400 };
  }
  // Past jobs never went through the live pipeline; reverting below COMPLETED
  // would turn them into an active In Progress job.
  if (job.isPastJob && job.status === JOB_STATUS.COMPLETED) {
    return { error: 'Cannot revert - past jobs are recorded as completed', status: 400 };
  }

  // A no-charge job skipped Billed/Paid - it goes straight back to Completed, unless it was
  // closed straight from being locked Incomplete, which never was Completed either.
  // A late job billed as Incomplete never was Completed: it goes back to where it was billed from.
  const closedNoCharge = job.status === JOB_STATUS.CLOSED && job.noCharge;
  const previousStatus =
    closedNoCharge && job.incompleteAt
      ? incompleteBilledFrom(job.statusHistory, JOB_STATUS.CLOSED)
      : closedNoCharge
        ? JOB_STATUS.COMPLETED
        : job.status === JOB_STATUS.BILLED && job.incompleteAt
          ? incompleteBilledFrom(job.statusHistory)
          : STATUS_ORDER[currentIdx - 1];

  const $set = { status: previousStatus };

  // Reverting FROM ASSIGNED clears the technician so it can be reassigned cleanly
  if (job.status === JOB_STATUS.ASSIGNED) {
    $set.assignedTechnician = null;
    $set.secondaryAssignedTechnician = null;
  }
  // Clear timestamp fields when stepping back past them
  if (job.status === JOB_STATUS.COMPLETED) $set.completedAt = null;
  if (job.status === JOB_STATUS.CLOSED && job.noCharge) {
    $set.noCharge = false;
    $set.noChargeReason = '';
    $set.noChargeAt = null;
  }
  if (job.status === JOB_STATUS.BILLED) {
    $set.billedAt = null;
    $set.invoiceNumber = '';
  }

  const historyEntry = {
    _id: new mongoose.Types.ObjectId(),
    fromStatus: job.status,
    toStatus: previousStatus,
    changedBy: user._id,
    changedAt: new Date(),
    notes: `Status reverted from ${job.status} to ${previousStatus} by ${user.name}`,
  };

  const updated = await Job.findOneAndUpdate(
    { _id: jobId, status: job.status },
    { $set, $push: { statusHistory: historyEntry } },
    { new: true }
  ).populate(POPULATE_FIELDS);

  if (!updated) {
    const current = await Job.findById(jobId).select('status').lean();
    if (!current) return { error: 'Job not found', status: 404 };
    return {
      error: `Conflict: job status was changed by another request (current: ${current.status}). Refresh and retry.`,
      status: 409,
    };
  }

  return { data: updated, revertedFrom: job.status, revertedTo: previousStatus };
}

module.exports = {
  createJob,
  transitionStatus,
  assignTechnician,
  updateJobDetails,
  revertStatus,
  validateTransition,
  checkTechAvailability,
  assignedTechsTimeOffError,
  ensureTechCertifiedForJobType,
  findJobTypeByName,
};
