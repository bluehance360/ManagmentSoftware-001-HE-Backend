// Pure FSR rules: no DB, no Mongoose. The form comes from the job's customer;
// whether a job gets an FSR at all comes from its job type's programming flag.

const { incompleteLocksWork } = require('../utils/jobEndDate');

const FSR_TEMPLATE = {
  STANDARD: 'STANDARD',
  WATTSTOPPER: 'WATTSTOPPER',
  LEVITON_EXTERNAL: 'LEVITON_EXTERNAL',
  KORE: 'KORE',
};

const FSR_STATUS = {
  NOT_STARTED: 'NOT_STARTED',
  IN_PROGRESS: 'IN_PROGRESS',
  SUBMITTED: 'SUBMITTED',
};

const FINISHED_JOB_STATUSES = ['COMPLETED', 'BILLED', 'PAID', 'CLOSED'];

const FSR_ACTION = {
  CREATE: 'create',
  RESET: 'reset',
  REMOVE: 'remove',
  NONE: 'none',
  KEEP_SUBMITTED: 'keep_submitted',
};

function isFsrTemplate(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(FSR_TEMPLATE, value);
}

// Same value as JobType.normalizedName.
function normalizeJobTypeKey(name) {
  return typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').toLowerCase() : '';
}

function normalizeLevitonExternalLink(value) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized) return '';
  return /^[a-z][a-z\d+\-.]*:/i.test(normalized) ? normalized : `https://${normalized}`;
}

function customerIdOf(customer) {
  if (!customer) return null;
  if (typeof customer === 'object' && customer._id != null) return String(customer._id);
  return String(customer);
}

function desiredFsrTemplateForJob(job, ctx) {
  const typeKey = normalizeJobTypeKey(job && job.jobType);
  if (ctx.programmingByTypeKey.get(typeKey) !== true) return null;
  const id = customerIdOf(job.customer);
  const template = id ? ctx.fsrTemplateByCustomerId.get(id) : undefined;
  return isFsrTemplate(template) ? template : FSR_TEMPLATE.STANDARD;
}

function planFsrChange(currentFsr, desiredTemplate) {
  const from = currentFsr ? currentFsr.templateKey : null;
  const to = desiredTemplate || null;
  const result = (action) => ({ action, fromTemplate: from, toTemplate: to });
  if (!currentFsr) return result(to ? FSR_ACTION.CREATE : FSR_ACTION.NONE);
  if (currentFsr.status === FSR_STATUS.SUBMITTED) {
    return result(from === to ? FSR_ACTION.NONE : FSR_ACTION.KEEP_SUBMITTED);
  }
  if (!to) return result(FSR_ACTION.REMOVE);
  return result(from === to ? FSR_ACTION.NONE : FSR_ACTION.RESET);
}

function withCustomerTemplate(ctx, customerId, template) {
  const fsrTemplateByCustomerId = new Map(ctx.fsrTemplateByCustomerId);
  fsrTemplateByCustomerId.set(String(customerId), template);
  return { ...ctx, programmingByTypeKey: new Map(ctx.programmingByTypeKey), fsrTemplateByCustomerId };
}

// isProgramming === null means the job type is deleted.
function withJobTypeProgramming(ctx, typeKey, isProgramming) {
  const programmingByTypeKey = new Map(ctx.programmingByTypeKey);
  if (isProgramming === null) programmingByTypeKey.delete(typeKey);
  else programmingByTypeKey.set(typeKey, Boolean(isProgramming));
  return { ...ctx, programmingByTypeKey, fsrTemplateByCustomerId: new Map(ctx.fsrTemplateByCustomerId) };
}

function summarizePlans(entries) {
  const summary = { create: 0, reset: 0, remove: 0, keptSubmitted: 0, unchanged: 0, changedOnFinishedJobs: 0 };
  for (const { action, jobStatus } of entries) {
    if (action === FSR_ACTION.CREATE) summary.create += 1;
    else if (action === FSR_ACTION.RESET) summary.reset += 1;
    else if (action === FSR_ACTION.REMOVE) summary.remove += 1;
    else if (action === FSR_ACTION.KEEP_SUBMITTED) summary.keptSubmitted += 1;
    else summary.unchanged += 1;
    const changed = action === FSR_ACTION.CREATE || action === FSR_ACTION.RESET || action === FSR_ACTION.REMOVE;
    if (changed && FINISHED_JOB_STATUSES.includes(jobStatus)) summary.changedOnFinishedJobs += 1;
  }
  return summary;
}

// The Leviton link only lives on LEVITON_EXTERNAL forms: kept across a reset that stays
// on Leviton, replaced when a new link is provided, cleared on any other template.
function nextLevitonLink({ currentLink, templateKey, providedLink }) {
  if (templateKey !== FSR_TEMPLATE.LEVITON_EXTERNAL) return '';
  if (providedLink !== undefined) return normalizeLevitonExternalLink(providedLink);
  return normalizeLevitonExternalLink(currentLink);
}

// One FSR "life": every reset gives the FSR a new identity. Same string as the web's
// getFsrDraftIdentity, which reads resetAt as the ISO string JSON gives for a Date.
function fsrIdentity(fsrDoc) {
  if (!fsrDoc) return '';
  const resetAt = fsrDoc.resetAt ? new Date(fsrDoc.resetAt).toISOString() : '';
  return `${fsrDoc._id}:${resetAt}`;
}

// A submit may name the FSR it was filled in for. Old clients send neither field and are
// never treated as stale.
function isStaleFsrSubmit(fsrDoc, { templateKey, fsrIdentity: identity } = {}) {
  if (templateKey != null && templateKey !== fsrDoc.templateKey) return true;
  if (identity != null && identity !== fsrIdentity(fsrDoc)) return true;
  return false;
}

// ── Past jobs: recorded as Completed; the assigned technician fills in the FSR ──

/**
 * A technician may open (unlock) a job's FSR: while the job is in progress, any time for a past job,
 * or once an Assigned / In Progress job is Incomplete (end date passed; `today` is YYYY-MM-DD).
 */
function techCanUnlockFsr(job, today) {
  return job?.status === 'IN_PROGRESS' || Boolean(job?.isPastJob) || incompleteLocksWork(job, today);
}

/** A past job whose FSR is opened to its technician (and stays on their reminders): Completed, with a tech. */
function pastJobFsrOpensToTech(job) {
  return Boolean(job?.isPastJob && job.status === 'COMPLETED' && job.assignedTechnician);
}

/** The technician gets the open-FSR reminders: job in progress, a Completed past job, or a recorded Incomplete job. */
function fsrTechReminderApplies(job) {
  if (!job?.assignedTechnician) return false;
  return job.status === 'IN_PROGRESS' || pastJobFsrOpensToTech(job) || incompleteLocksWork(job);
}

function pastJobFsrOpenMessage(job) {
  return `The FSR for past job "${job.title}" is open to you. Please fill it in and submit it.`;
}

module.exports = {
  FSR_TEMPLATE,
  FSR_STATUS,
  FINISHED_JOB_STATUSES,
  FSR_ACTION,
  isFsrTemplate,
  normalizeJobTypeKey,
  normalizeLevitonExternalLink,
  desiredFsrTemplateForJob,
  planFsrChange,
  withCustomerTemplate,
  withJobTypeProgramming,
  summarizePlans,
  nextLevitonLink,
  fsrIdentity,
  isStaleFsrSubmit,
  techCanUnlockFsr,
  pastJobFsrOpensToTech,
  fsrTechReminderApplies,
  pastJobFsrOpenMessage,
};
