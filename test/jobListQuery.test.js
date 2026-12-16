const test = require('node:test');
const assert = require('node:assert/strict');
const { jobListSort, jobListSkip, withCalendarRange } = require('../src/utils/jobListQuery');

test('jobListSort: by scheduled date for the jobs page, newest created otherwise', () => {
  assert.deepEqual(jobListSort('scheduled_desc'), { scheduledDate: -1, _id: -1 });
  assert.deepEqual(jobListSort('scheduled_asc'), { scheduledDate: 1, _id: 1 });
  assert.deepEqual(jobListSort(undefined), { createdAt: -1 });
  assert.deepEqual(jobListSort('bogus'), { createdAt: -1 });
});

test('jobListSkip: an offset (next batch) wins over the page number', () => {
  assert.equal(jobListSkip({ page: '3', limit: '20' }), 40);
  assert.equal(jobListSkip({ page: undefined, limit: '20' }), 0);
  assert.equal(jobListSkip({ page: '3', limit: '50', offset: '100' }), 100);
  assert.equal(jobListSkip({ page: '1', limit: '50', offset: '0' }), 0);
  assert.equal(jobListSkip({ page: '2', limit: '50', offset: '-5' }), 50, 'bad offset → page');
  assert.equal(jobListSkip({ page: '2', limit: '50', offset: 'x' }), 50, 'bad offset → page');
});

const startsOrRunsInto = (from) => ({ $or: [{ scheduledDate: { $gte: from } }, { endDate: { $gte: from } }] });

test('withCalendarRange: scheduled by the end of the range, and scheduled or still running at its start', () => {
  assert.deepEqual(withCalendarRange({}, '2026-12-01', '2026-12-31'), {
    $and: [{ scheduledDate: { $lte: '2026-12-31' } }, startsOrRunsInto('2026-12-01')],
  });
  assert.deepEqual(withCalendarRange({}, '2026-12-01', undefined), { $and: [startsOrRunsInto('2026-12-01')] });
  assert.deepEqual(withCalendarRange({}, undefined, '2026-12-31'), { $and: [{ scheduledDate: { $lte: '2026-12-31' } }] });
});

test('withCalendarRange: only real YYYY-MM-DD dates; no range leaves the filter as it is', () => {
  const filter = { status: 'ASSIGNED' };
  assert.equal(withCalendarRange(filter, '12/01/2026', { $ne: 1 }), filter);
  assert.equal(withCalendarRange(filter, undefined, undefined), filter);
});

test('withCalendarRange: keeps the filter\'s own $or and $and (technician and customer filters)', () => {
  const filter = { $or: [{ a: 1 }, { b: 2 }], $and: [{ c: 3 }], status: 'ASSIGNED' };
  assert.deepEqual(withCalendarRange(filter, '2026-12-01', '2026-12-31'), {
    $or: [{ a: 1 }, { b: 2 }],
    status: 'ASSIGNED',
    $and: [{ c: 3 }, { scheduledDate: { $lte: '2026-12-31' } }, startsOrRunsInto('2026-12-01')],
  });
});

test('withAssignedToUser: jobs where the user is the primary or secondary technician, ANDed with the rest', () => {
  const { withAssignedToUser } = require('../src/utils/jobListQuery');
  const mine = { $or: [{ assignedTechnician: 'b1' }, { secondaryAssignedTechnician: 'b1' }] };
  assert.deepEqual(withAssignedToUser({ status: 'ASSIGNED' }, 'b1'), { status: 'ASSIGNED', $and: [mine] });
  assert.deepEqual(withAssignedToUser({ $and: [{ x: 1 }] }, 'b1'), { $and: [{ x: 1 }, mine] });
});
