const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/utils/jobEndDate');

test('endDateRuleError: no end date is always fine', () => {
  assert.equal(E.endDateRuleError({ endDate: null, scheduledDate: '2026-12-10', today: '2026-12-10' }), null);
  assert.equal(E.endDateRuleError({ endDate: '', isPastJob: true }), null);
});

test("endDateRuleError: a past job's end date is the day it was completed", () => {
  const pastJob = (over) => E.endDateRuleError({ scheduledDate: '2026-12-08', today: '2026-12-14', isPastJob: true, ...over });
  assert.equal(pastJob({ endDate: '2026-12-11' }), null);
  assert.equal(pastJob({ endDate: '2026-12-14' }), null, 'completed today is fine');
  assert.equal(pastJob({ endDate: '2026-12-08' }), null, 'same day as the start is fine');
  assert.equal(pastJob({ endDate: '2026-12-07' }), "Completion date can't be before the start date");
  assert.equal(pastJob({ endDate: '2026-12-15' }), 'Completion date cannot be in the future');
});

test('endDateRuleError: not before the scheduled date (same day is fine)', () => {
  assert.equal(
    E.endDateRuleError({ endDate: '2026-12-09', scheduledDate: '2026-12-10' }),
    "End date can't be before the scheduled date"
  );
  assert.equal(E.endDateRuleError({ endDate: '2026-12-10', scheduledDate: '2026-12-10' }), null);
  assert.equal(E.endDateRuleError({ endDate: '2026-12-15', scheduledDate: '2026-12-10' }), null);
});

test('endDateRuleError: not in the past when today is given (today is fine)', () => {
  assert.equal(
    E.endDateRuleError({ endDate: '2026-12-09', scheduledDate: '2026-12-01', today: '2026-12-10' }),
    'End date cannot be in the past'
  );
  assert.equal(E.endDateRuleError({ endDate: '2026-12-10', scheduledDate: '2026-12-01', today: '2026-12-10' }), null);
  // No today → an end date already in the past is kept (e.g. editing other fields).
  assert.equal(E.endDateRuleError({ endDate: '2026-12-09', scheduledDate: '2026-12-01' }), null);
});

const SCHEDULED_IN_PAST =
  'Scheduled date cannot be in the past. If the work has already started, set an end date of today or later.';

test('scheduledDateRuleError: a job can be scheduled today or later', () => {
  const rule = (scheduledDate) => E.scheduledDateRuleError({ scheduledDate, today: '2026-12-11' });
  assert.equal(rule('2026-12-11'), null);
  assert.equal(rule('2026-12-20'), null);
  assert.equal(rule('2026-12-10'), SCHEDULED_IN_PAST);
});

test('scheduledDateRuleError: a job that already started may start in the past when it ends today or later', () => {
  const rule = (endDate) => E.scheduledDateRuleError({ scheduledDate: '2026-12-08', endDate, today: '2026-12-11' });
  assert.equal(rule('2026-12-11'), null, 'General Dynamics: worked 12/8–12/11, entered on 12/11');
  assert.equal(rule('2026-12-15'), null);
  assert.equal(rule('2026-12-10'), SCHEDULED_IN_PAST, 'ended before today: not a live job');
  assert.equal(rule(''), SCHEDULED_IN_PAST);
});

test("scheduledDateRuleError: a past job's dates can't be in the future", () => {
  const rule = (scheduledDate, endDate) =>
    E.scheduledDateRuleError({ scheduledDate, endDate, today: '2026-12-14', isPastJob: true });
  assert.equal(rule('2026-12-08'), null);
  assert.equal(rule('2026-12-14'), null);
  assert.equal(rule('2026-12-08', '2026-12-11'), null);
  assert.equal(rule('2026-12-15'), 'Completion date cannot be in the future', 'one-day job: its date is the completion date');
  assert.equal(rule('2026-12-15', '2026-12-16'), 'Start date cannot be in the future');
});

test('scheduledDateRuleError: nothing to check without a scheduled date', () => {
  assert.equal(E.scheduledDateRuleError({ scheduledDate: null, today: '2026-12-11' }), null);
});

test('endDateChanged compares dates, treating empty values alike', () => {
  assert.equal(E.endDateChanged('2026-12-10', '2026-12-10'), false);
  assert.equal(E.endDateChanged(undefined, null), false);
  assert.equal(E.endDateChanged('', null), false);
  assert.equal(E.endDateChanged(null, '2026-12-10'), true);
  assert.equal(E.endDateChanged('2026-12-10', null), true);
  assert.equal(E.endDateChanged('2026-12-10', '2026-12-11'), true);
});

test('isPastEndDate: only unfinished, non-past jobs whose end date is before today', () => {
  const job = (over = {}) => ({ status: 'IN_PROGRESS', endDate: '2026-12-09', ...over });
  assert.equal(E.isPastEndDate(job(), '2026-12-10'), true);
  for (const status of E.NOT_DONE_STATUSES) assert.equal(E.isPastEndDate(job({ status }), '2026-12-10'), true);
  for (const status of ['COMPLETED', 'BILLED', 'PAID', 'CLOSED']) {
    assert.equal(E.isPastEndDate(job({ status }), '2026-12-10'), false);
  }
  assert.equal(E.isPastEndDate(job({ endDate: '2026-12-10' }), '2026-12-10'), false, 'the end date itself is still on time');
  assert.equal(E.isPastEndDate(job({ endDate: null }), '2026-12-10'), false);
  assert.equal(E.isPastEndDate(job({ isPastJob: true }), '2026-12-10'), false);
  assert.equal(E.isPastEndDate(null, '2026-12-10'), false);
});

test('nextDateOnly crosses month and year ends', () => {
  assert.equal(E.nextDateOnly('2026-12-10'), '2026-12-11');
  assert.equal(E.nextDateOnly('2026-02-28'), '2026-03-01');
  assert.equal(E.nextDateOnly('2026-12-31'), '2027-01-01');
  assert.equal(E.nextDateOnly('nope'), null);
});

test('endDateChangeMessage: set, changed, removed', () => {
  const actor = 'Ann (Admin)';
  assert.equal(
    E.endDateChangeMessage({ title: 'Panel swap', from: null, to: '2026-12-12', actor }),
    'End date of job "Panel swap" set to Dec 12, 2026 by Ann (Admin)'
  );
  assert.equal(
    E.endDateChangeMessage({ title: 'Panel swap', from: '2026-12-10', to: '2026-12-12', actor }),
    'End date of job "Panel swap" changed from Dec 10, 2026 to Dec 12, 2026 by Ann (Admin)'
  );
  assert.equal(
    E.endDateChangeMessage({ title: 'Panel swap', from: '2026-12-10', to: null, actor }),
    'End date of job "Panel swap" removed by Ann (Admin)'
  );
});

test('endDatePassedMessage says it is Incomplete and mentions an FSR that is not submitted', () => {
  assert.equal(
    E.endDatePassedMessage({ title: 'Panel swap', endDate: '2026-12-10', fsrPending: false }),
    'Job "Panel swap" passed its end date (Dec 10, 2026) without being completed and is now Incomplete. It can no longer be started or marked completed.'
  );
  assert.equal(
    E.endDatePassedMessage({ title: 'Panel swap', endDate: '2026-12-10', fsrPending: true }),
    'Job "Panel swap" passed its end date (Dec 10, 2026) without being completed and is now Incomplete. It can no longer be started or marked completed. Its FSR is open and still needs to be submitted.'
  );
});

test('isIncomplete: stored once recorded (any status, any end date), else worked out from the end date', () => {
  const at = new Date('2026-12-11T16:00:00Z');
  assert.equal(E.isIncomplete({ status: 'BILLED', endDate: '2026-12-10', incompleteAt: at }, '2026-12-12'), true);
  assert.equal(E.isIncomplete({ status: 'ASSIGNED', endDate: '2027-01-30', incompleteAt: at }, '2026-12-12'), true);
  assert.equal(E.isIncomplete({ status: 'ASSIGNED', endDate: '2026-12-10' }, '2026-12-11'), true);
  assert.equal(E.isIncomplete({ status: 'ASSIGNED', endDate: '2026-12-10' }, '2026-12-10'), false);
  assert.equal(E.isIncomplete({ status: 'ASSIGNED', endDate: '2026-12-10' }), false, 'no today: only the stored mark counts');
  assert.equal(E.isIncomplete(null, '2026-12-11'), false);
});

test('incompleteLocksWork: Incomplete and still Assigned or In Progress', () => {
  const at = new Date();
  assert.equal(E.incompleteLocksWork({ status: 'ASSIGNED', incompleteAt: at }), true);
  assert.equal(E.incompleteLocksWork({ status: 'IN_PROGRESS', endDate: '2026-12-10' }, '2026-12-11'), true);
  assert.equal(E.incompleteLocksWork({ status: 'CONFIRMED', incompleteAt: at }), false);
  assert.equal(E.incompleteLocksWork({ status: 'BILLED', incompleteAt: at }), false);
  assert.equal(E.incompleteLocksWork({ status: 'IN_PROGRESS', endDate: '2026-12-12' }, '2026-12-11'), false);
});

test('incompleteMoveError: no start, no complete; other moves are left to the normal rules', () => {
  const job = { status: 'ASSIGNED', endDate: '2026-12-10', incompleteAt: new Date() };
  assert.equal(
    E.incompleteMoveError(job, 'IN_PROGRESS'),
    'This job is Incomplete: its end date (Dec 10, 2026) has passed, so work can\'t be started. The FSR can still be filled in and submitted.'
  );
  assert.equal(
    E.incompleteMoveError({ ...job, status: 'IN_PROGRESS' }, 'COMPLETED'),
    'This job is Incomplete: its end date (Dec 10, 2026) has passed, so it can\'t be marked completed. Once the FSR is submitted, an admin or office manager can mark it as billed.'
  );
  assert.equal(E.incompleteMoveError(job, 'BILLED'), null);
  assert.equal(E.incompleteMoveError(job, 'CONFIRMED'), null);
});

test('incompleteBilledFrom: the status a late job was billed from (latest), else In Progress', () => {
  const history = [
    { fromStatus: 'ASSIGNED', toStatus: 'IN_PROGRESS' },
    { fromStatus: 'IN_PROGRESS', toStatus: 'BILLED' },
    { fromStatus: 'BILLED', toStatus: 'IN_PROGRESS' },
    { fromStatus: 'IN_PROGRESS', toStatus: 'ASSIGNED' },
    { fromStatus: 'ASSIGNED', toStatus: 'BILLED' },
  ];
  assert.equal(E.incompleteBilledFrom(history), 'ASSIGNED');
  assert.equal(E.incompleteBilledFrom(history.slice(0, 2)), 'IN_PROGRESS');
  assert.equal(E.incompleteBilledFrom([{ fromStatus: 'COMPLETED', toStatus: 'BILLED' }]), 'IN_PROGRESS');
  assert.equal(E.incompleteBilledFrom(undefined), 'IN_PROGRESS');

  const noChargeHistory = [
    { fromStatus: 'ASSIGNED', toStatus: 'IN_PROGRESS' },
    { fromStatus: 'IN_PROGRESS', toStatus: 'CLOSED' },
  ];
  assert.equal(E.incompleteBilledFrom(noChargeHistory, 'CLOSED'), 'IN_PROGRESS');
  assert.equal(
    E.incompleteBilledFrom([{ fromStatus: 'ASSIGNED', toStatus: 'CLOSED' }], 'CLOSED'),
    'ASSIGNED'
  );
});

test('jobDateSpan: scheduled date through end date, else only the scheduled date', () => {
  assert.deepEqual(E.jobDateSpan('2026-12-10', '2026-12-14'), { from: '2026-12-10', to: '2026-12-14' });
  assert.deepEqual(E.jobDateSpan('2026-12-10', null), { from: '2026-12-10', to: '2026-12-10' });
  assert.deepEqual(E.jobDateSpan('2026-12-10', '2026-12-10'), { from: '2026-12-10', to: '2026-12-10' });
  // An end date before the scheduled date is ignored
  assert.deepEqual(E.jobDateSpan('2026-12-10', '2026-12-08'), { from: '2026-12-10', to: '2026-12-10' });
  assert.equal(E.jobDateSpan(null, '2026-12-14'), null);
});

test('timeOffReason: the reason, plus the days off when the job runs several days', () => {
  const timeout = { reason: 'Vacation', startDate: '2026-12-12', endDate: '2026-12-13' };
  const oneDay = { from: '2026-12-12', to: '2026-12-12' };
  const range = { from: '2026-12-10', to: '2026-12-14' };
  assert.equal(E.timeOffReason(timeout, oneDay), 'Vacation');
  assert.equal(E.timeOffReason(timeout, range), 'Vacation (off Dec 12 – Dec 13)');
  assert.equal(
    E.timeOffReason({ startDate: '2026-12-12', endDate: '2026-12-12' }, range),
    'Currently on time-off / leave (off Dec 12)'
  );
  assert.equal(E.timeOffReason({}, oneDay, 'Timeout / leave'), 'Timeout / leave');
});
