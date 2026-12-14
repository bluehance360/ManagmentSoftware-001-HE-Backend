// Pure rules for customers billed on one combined invoice (e.g. every few months): their finished
// jobs wait at Completed until the invoice is sent, then are billed together under its invoice #.
// No DB, no Mongoose.

const { incompleteLocksWork } = require('./jobEndDate');

const INVOICE_NUMBER_MAX_LENGTH = 50;

/** Trimmed, inner spaces collapsed, a leading "#" dropped. '' for anything but a string. */
function normalizeInvoiceNumber(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().replace(/^#\s*/, '');
}

/** Why an invoice # can't be used, or null. */
function invoiceNumberError(value, { required = false } = {}) {
  if (value !== undefined && value !== null && typeof value !== 'string') return 'Invoice # must be text';
  const invoiceNumber = normalizeInvoiceNumber(value);
  if (!invoiceNumber) return required ? 'Invoice # is required' : null;
  if (invoiceNumber.length > INVOICE_NUMBER_MAX_LENGTH) {
    return `Invoice # must be ${INVOICE_NUMBER_MAX_LENGTH} characters or fewer`;
  }
  return null;
}

/** Status-history note for a job billed on an invoice; just the notes without one. */
function billedOnInvoiceNote(invoiceNumber, notes) {
  const extra = typeof notes === 'string' ? notes.trim() : '';
  if (!invoiceNumber) return extra;
  const note = `Billed on invoice #${invoiceNumber}`;
  return extra ? `${note} · ${extra}` : note;
}

/**
 * Ready to go on the customer's combined invoice: Completed, or Incomplete (billed by the office
 * instead of completed) once its FSR is submitted or it has none. A job whose work moved to its
 * return visit isn't: the return visit is billed.
 */
function isWaitingForCombinedInvoice(job, today) {
  if (!job || job.hasLinkedReturnVisit) return false;
  if (job.status === 'COMPLETED') return true;
  if (!incompleteLocksWork(job, today)) return false;
  return !job.fsrSummary || job.fsrSummary.status === 'SUBMITTED';
}

function toIso(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function scheduledKey(job) {
  return toIso(job.scheduledDate) || '\uffff';
}

/**
 * Sent invoices from billed jobs: one row per invoice #, with its jobs (earliest scheduled first)
 * and how many are still unpaid. Sent = the earliest billing date among its jobs. Newest invoice first.
 */
function groupInvoices(jobs) {
  const byNumber = new Map();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const invoiceNumber = job?.invoiceNumber;
    if (!invoiceNumber) continue;
    const row = byNumber.get(invoiceNumber) || { invoiceNumber, jobCount: 0, unpaidCount: 0, sentAt: null, jobs: [] };
    row.jobCount += 1;
    if (job.status === 'BILLED') row.unpaidCount += 1;
    const billedAt = toIso(job.billedAt);
    if (billedAt && (!row.sentAt || billedAt < row.sentAt)) row.sentAt = billedAt;
    row.jobs.push({ _id: job._id, title: job.title, scheduledDate: job.scheduledDate || null, status: job.status });
    byNumber.set(invoiceNumber, row);
  }
  const rows = [...byNumber.values()];
  rows.forEach((row) => row.jobs.sort((a, b) => scheduledKey(a).localeCompare(scheduledKey(b))));
  return rows.sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));
}

function jobsCount(count) {
  return `${count} job${count === 1 ? '' : 's'}`;
}

function invoiceSentMessage({ customerName, invoiceNumber, count, actor }) {
  return `Invoice #${invoiceNumber} for "${customerName}" sent: ${jobsCount(count)} marked as billed by ${actor}`;
}

function invoicePaidMessage({ customerName, invoiceNumber, count, actor }) {
  return `Invoice #${invoiceNumber} for "${customerName}" paid: ${jobsCount(count)} marked as paid by ${actor}`;
}

module.exports = {
  INVOICE_NUMBER_MAX_LENGTH,
  normalizeInvoiceNumber,
  invoiceNumberError,
  billedOnInvoiceNote,
  isWaitingForCombinedInvoice,
  groupInvoices,
  invoiceSentMessage,
  invoicePaidMessage,
};
