const test = require('node:test');
const assert = require('node:assert/strict');
const { jobListSort, jobListSkip, scheduledDateRange } = require('../src/utils/jobListQuery');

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

test('scheduledDateRange: both ends inclusive; only real YYYY-MM-DD dates', () => {
  assert.deepEqual(scheduledDateRange('2026-12-01', '2026-12-31'), {
    scheduledDate: { $gte: '2026-12-01', $lte: '2026-12-31' },
  });
  assert.deepEqual(scheduledDateRange('2026-12-01', undefined), { scheduledDate: { $gte: '2026-12-01' } });
  assert.deepEqual(scheduledDateRange(undefined, '2026-12-31'), { scheduledDate: { $lte: '2026-12-31' } });
  assert.deepEqual(scheduledDateRange('12/01/2026', { $ne: 1 }), {});
  assert.deepEqual(scheduledDateRange(undefined, undefined), {});
});
