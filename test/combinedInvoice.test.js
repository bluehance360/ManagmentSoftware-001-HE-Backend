const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/utils/combinedInvoice');

const TODAY = '2026-12-14';

test('normalizeInvoiceNumber: trims, collapses spaces and drops a leading #', () => {
  assert.equal(C.normalizeInvoiceNumber('  1234 '), '1234');
  assert.equal(C.normalizeInvoiceNumber('CLS  Q4\t2026'), 'CLS Q4 2026');
  assert.equal(C.normalizeInvoiceNumber('#1234'), '1234');
  assert.equal(C.normalizeInvoiceNumber(' # 1234'), '1234');
  assert.equal(C.normalizeInvoiceNumber(undefined), '');
  assert.equal(C.normalizeInvoiceNumber(1234), '');
});

test('invoiceNumberError: required when asked, and never too long', () => {
  assert.equal(C.invoiceNumberError('', { required: true }), 'Invoice # is required');
  assert.equal(C.invoiceNumberError(' # ', { required: true }), 'Invoice # is required');
  assert.equal(C.invoiceNumberError('', { required: false }), null);
  assert.equal(C.invoiceNumberError('1234', { required: true }), null);
  assert.equal(C.invoiceNumberError('x'.repeat(50), { required: true }), null);
  assert.equal(C.invoiceNumberError('x'.repeat(51), { required: false }), 'Invoice # must be 50 characters or fewer');
  assert.equal(C.invoiceNumberError(42, { required: false }), 'Invoice # must be text');
});

test('billedOnInvoiceNote: names the invoice, keeps any notes', () => {
  assert.equal(C.billedOnInvoiceNote('1234'), 'Billed on invoice #1234');
  assert.equal(C.billedOnInvoiceNote('1234', '  sent by email '), 'Billed on invoice #1234 · sent by email');
  assert.equal(C.billedOnInvoiceNote('', 'just notes'), 'just notes');
  assert.equal(C.billedOnInvoiceNote('', ''), '');
});

test('isWaitingForCombinedInvoice: Completed jobs wait for the invoice', () => {
  assert.equal(C.isWaitingForCombinedInvoice({ status: 'COMPLETED' }, TODAY), true);
});

test('isWaitingForCombinedInvoice: a job whose work moved to its return visit does not (the visit is billed)', () => {
  assert.equal(C.isWaitingForCombinedInvoice({ status: 'COMPLETED', hasLinkedReturnVisit: true }, TODAY), false);
});

test('isWaitingForCombinedInvoice: billed, paid and not-yet-done jobs do not', () => {
  for (const status of ['TENTATIVE', 'CONFIRMED', 'ASSIGNED', 'IN_PROGRESS', 'BILLED', 'PAID', 'CLOSED']) {
    assert.equal(C.isWaitingForCombinedInvoice({ status, endDate: '2026-12-20' }, TODAY), false, status);
  }
  assert.equal(C.isWaitingForCombinedInvoice(null, TODAY), false);
});

test('isWaitingForCombinedInvoice: an Incomplete job waits once its FSR is submitted (or it has none)', () => {
  const incomplete = { status: 'IN_PROGRESS', incompleteAt: '2026-12-10T08:00:00Z' };
  assert.equal(C.isWaitingForCombinedInvoice({ ...incomplete, fsrSummary: null }, TODAY), true, 'no FSR');
  assert.equal(C.isWaitingForCombinedInvoice({ ...incomplete, fsrSummary: { status: 'SUBMITTED' } }, TODAY), true);
  assert.equal(C.isWaitingForCombinedInvoice({ ...incomplete, fsrSummary: { status: 'IN_PROGRESS' } }, TODAY), false);
  assert.equal(C.isWaitingForCombinedInvoice({ ...incomplete, fsrSummary: { status: 'NOT_STARTED' } }, TODAY), false);
  // Past its end date before the scheduler recorded it.
  const lateAssigned = { status: 'ASSIGNED', scheduledDate: '2026-12-01', endDate: '2026-12-10', fsrSummary: { status: 'SUBMITTED' } };
  assert.equal(C.isWaitingForCombinedInvoice(lateAssigned, TODAY), true);
});

test('groupInvoices: one row per invoice #, oldest billing date as when it was sent, newest invoice first', () => {
  const jobs = [
    { invoiceNumber: 'A-1', status: 'PAID', billedAt: '2026-08-01T10:00:00Z' },
    { invoiceNumber: 'B-2', status: 'BILLED', billedAt: '2026-12-01T10:00:00Z' },
    { invoiceNumber: 'A-1', status: 'CLOSED', billedAt: '2026-08-01T10:05:00Z' },
    { invoiceNumber: 'B-2', status: 'PAID', billedAt: '2026-12-03T10:00:00Z' },
    { invoiceNumber: 'B-2', status: 'BILLED', billedAt: '2026-11-30T09:00:00Z' },
    { invoiceNumber: '', status: 'BILLED', billedAt: '2026-12-05T10:00:00Z' },
  ];
  const totals = C.groupInvoices(jobs).map(({ jobs: _jobs, ...row }) => row);
  assert.deepEqual(totals, [
    { invoiceNumber: 'B-2', jobCount: 3, unpaidCount: 2, sentAt: '2026-11-30T09:00:00.000Z' },
    { invoiceNumber: 'A-1', jobCount: 2, unpaidCount: 0, sentAt: '2026-08-01T10:00:00.000Z' },
  ]);
  assert.deepEqual(C.groupInvoices([]), []);
  assert.deepEqual(C.groupInvoices(undefined), []);
});

test('groupInvoices: a job with no billing date still counts', () => {
  const [row] = C.groupInvoices([{ invoiceNumber: '9', status: 'BILLED', billedAt: null }]);
  assert.equal(row.jobCount, 1);
  assert.equal(row.sentAt, null);
});

test('groupInvoices: lists the jobs on each invoice, earliest scheduled first', () => {
  const [row] = C.groupInvoices([
    { _id: 'j2', title: '10250 Constellation', scheduledDate: '2026-11-06', invoiceNumber: '7', status: 'BILLED', billedAt: '2026-12-01' },
    { _id: 'j1', title: '1 Main St', scheduledDate: '2026-09-02', invoiceNumber: '7', status: 'PAID', billedAt: '2026-12-01', notes: 'x' },
    { _id: 'j3', title: 'No date', invoiceNumber: '7', status: 'BILLED', billedAt: '2026-12-01' },
  ]);
  assert.deepEqual(row.jobs, [
    { _id: 'j1', title: '1 Main St', scheduledDate: '2026-09-02', status: 'PAID' },
    { _id: 'j2', title: '10250 Constellation', scheduledDate: '2026-11-06', status: 'BILLED' },
    { _id: 'j3', title: 'No date', scheduledDate: null, status: 'BILLED' },
  ]);
});

test('invoice notification messages', () => {
  assert.equal(
    C.invoiceSentMessage({ customerName: 'CLS', invoiceNumber: '1234', count: 12, actor: 'Trish (Office Manager)' }),
    'Invoice #1234 for "CLS" sent: 12 jobs marked as billed by Trish (Office Manager)'
  );
  assert.equal(
    C.invoiceSentMessage({ customerName: 'CLS', invoiceNumber: '1234', count: 1, actor: 'Trish' }),
    'Invoice #1234 for "CLS" sent: 1 job marked as billed by Trish'
  );
  assert.equal(
    C.invoicePaidMessage({ customerName: 'CLS', invoiceNumber: '1234', count: 3, actor: 'Trish' }),
    'Invoice #1234 for "CLS" paid: 3 jobs marked as paid by Trish'
  );
});

test('groupInvoices: orders jobs by real dates, not by how a Date prints', () => {
  const [row] = C.groupInvoices([
    { _id: 'nov', invoiceNumber: '7', status: 'BILLED', scheduledDate: new Date('2026-11-06T12:00:00Z') },
    { _id: 'aug', invoiceNumber: '7', status: 'BILLED', scheduledDate: new Date('2026-08-20T12:00:00Z') },
  ]);
  assert.deepEqual(row.jobs.map((job) => job._id), ['aug', 'nov']);
});
