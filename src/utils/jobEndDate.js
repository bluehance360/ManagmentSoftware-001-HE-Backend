// Pure rules for a job's optional end date. No DB, no Mongoose.
// See docs/superpowers/plans/2026-12-10-job-end-date.md.

const { normalizeDateOnly, formatDateOnly } = require('./dateOnly');

/** Statuses of a job that isn't done yet: past its end date, such a job is Incomplete. */
const NOT_DONE_STATUSES = ['TENTATIVE', 'CONFIRMED', 'ASSIGNED', 'IN_PROGRESS'];

/**
 * Why this end date can't be saved, or null. All dates are YYYY-MM-DD.
 * A past job's end date is the day it was completed (its scheduled date is then the start).
 * Pass `today` when the end date is being set or changed: a new end date can't be in the past
 * (a past job's: can't be in the future).
 */
function endDateRuleError({ endDate, scheduledDate, today, isPastJob } = {}) {
  if (!endDate) return null;
  if (isPastJob) {
    if (scheduledDate && endDate < scheduledDate) return "Completion date can't be before the start date";
    if (today && endDate > today) return 'Completion date cannot be in the future';
    return null;
  }
  if (scheduledDate && endDate < scheduledDate) return "End date can't be before the scheduled date";
  if (today && endDate < today) return 'End date cannot be in the past';
  return null;
}

/**
 * Why this scheduled (start) date can't be saved, or null. All dates are YYYY-MM-DD.
 * A job can't be scheduled in the past, unless it has already started and ends today or later.
 * A past job's dates can't be in the future: without an end date, its date is the completion date.
 */
function scheduledDateRuleError({ scheduledDate, endDate, today, isPastJob } = {}) {
  if (!scheduledDate || !today) return null;
  if (isPastJob) {
    if (scheduledDate <= today) return null;
    return endDate ? 'Start date cannot be in the future' : 'Completion date cannot be in the future';
  }
  if (scheduledDate >= today || (endDate && endDate >= today)) return null;
  return 'Scheduled date cannot be in the past. If the work has already started, set an end date of today or later.';
}

function endDateChanged(before, after) {
  return (normalizeDateOnly(before) || null) !== (normalizeDateOnly(after) || null);
}

/** Incomplete: the end date is before `today` (YYYY-MM-DD) and the job isn't done. Past jobs never are. */
function isPastEndDate(job, today) {
  const endDate = normalizeDateOnly(job?.endDate);
  if (!endDate || !today || job.isPastJob) return false;
  return NOT_DONE_STATUSES.includes(job.status) && endDate < today;
}

/** The day after a YYYY-MM-DD date, or null. */
function nextDateOnly(dateOnly) {
  const normalized = normalizeDateOnly(dateOnly);
  if (!normalized) return null;
  const [year, month, day] = normalized.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

function endDateChangeMessage({ title, from, to, actor }) {
  const subject = `End date of job "${title}"`;
  if (!to) return `${subject} removed by ${actor}`;
  if (!from) return `${subject} set to ${formatDateOnly(to)} by ${actor}`;
  return `${subject} changed from ${formatDateOnly(from)} to ${formatDateOnly(to)} by ${actor}`;
}

function endDatePassedMessage({ title, endDate, fsrPending }) {
  const message =
    `Job "${title}" passed its end date (${formatDateOnly(endDate)}) without being completed and is now Incomplete. ` +
    'It can no longer be started or marked completed.';
  return fsrPending ? `${message} Its FSR is open and still needs to be submitted.` : message;
}

// ── Incomplete locks the job: it's never started or completed late; the office bills it instead ──

/** An Incomplete job still at these statuses can't move on; the office may bill it straight from them. */
const INCOMPLETE_WORK_STATUSES = ['ASSIGNED', 'IN_PROGRESS'];

/**
 * Incomplete for good once recorded (`incompleteAt`), whatever its status or end date since.
 * Before the scheduler records it, worked out from the end date (pass `today`).
 */
function isIncomplete(job, today) {
  return Boolean(job?.incompleteAt) || isPastEndDate(job, today);
}

/** Incomplete and still Assigned / In Progress: no start, no complete; FSR open to the tech; the office can bill it. */
function incompleteLocksWork(job, today) {
  return isIncomplete(job, today) && INCOMPLETE_WORK_STATUSES.includes(job.status);
}

/** Why an Incomplete job can't move to `newStatus`, or null (other moves follow the normal rules). */
function incompleteMoveError(job, newStatus) {
  const prefix = `This job is Incomplete: its end date (${formatDateOnly(job.endDate)}) has passed, so`;
  if (newStatus === 'IN_PROGRESS') {
    return `${prefix} work can't be started. The FSR can still be filled in and submitted.`;
  }
  if (newStatus === 'COMPLETED') {
    return `${prefix} it can't be marked completed. Once the FSR is submitted, an admin or office manager can mark it as billed.`;
  }
  return null;
}

/**
 * The status a late job was closed out from (where Undo takes it back to): the latest move to
 * `toStatus` (BILLED, or CLOSED for a no-charge close), else In Progress.
 */
function incompleteBilledFrom(statusHistory, toStatus = 'BILLED') {
  const history = Array.isArray(statusHistory) ? statusHistory : [];
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (entry && entry.toStatus === toStatus) {
      return INCOMPLETE_WORK_STATUSES.includes(entry.fromStatus) ? entry.fromStatus : 'IN_PROGRESS';
    }
  }
  return 'IN_PROGRESS';
}

const INCOMPLETE_DATES_LOCKED_MESSAGE =
  "This job is Incomplete (its end date has passed), so its dates can't be changed.";

// ── Tech time-off across the job's days ──

/**
 * The days a job runs, as { from, to } (YYYY-MM-DD): its scheduled date through its end date,
 * or only its scheduled date. null without a scheduled date.
 */
function jobDateSpan(scheduledDate, endDate) {
  const from = normalizeDateOnly(scheduledDate);
  if (!from) return null;
  const to = normalizeDateOnly(endDate);
  return { from, to: to && to > from ? to : from };
}

/**
 * Why a tech can't take the job: the time-off's reason (or `fallback`), plus the days off
 * when the job runs several days, so it's clear which of them clash.
 */
function timeOffReason(timeout, span, fallback = 'Currently on time-off / leave') {
  const reason = timeout?.reason || fallback;
  const start = normalizeDateOnly(timeout?.startDate);
  if (!span || span.from === span.to || !start) return reason;
  const end = normalizeDateOnly(timeout.endDate) || start;
  const short = { month: 'short', day: 'numeric' };
  const days = start === end
    ? formatDateOnly(start, short)
    : `${formatDateOnly(start, short)} – ${formatDateOnly(end, short)}`;
  return `${reason} (off ${days})`;
}

module.exports = {
  NOT_DONE_STATUSES,
  endDateRuleError,
  scheduledDateRuleError,
  endDateChanged,
  isPastEndDate,
  nextDateOnly,
  endDateChangeMessage,
  endDatePassedMessage,
  INCOMPLETE_WORK_STATUSES,
  isIncomplete,
  incompleteLocksWork,
  incompleteMoveError,
  incompleteBilledFrom,
  INCOMPLETE_DATES_LOCKED_MESSAGE,
  jobDateSpan,
  timeOffReason,
};
