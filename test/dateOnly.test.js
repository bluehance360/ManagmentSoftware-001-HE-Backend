const test = require('node:test');
const assert = require('node:assert/strict');
const { toLocalDateOnly } = require('../src/utils/dateOnly');

// The server runs in UTC, but "today" for job dates is the day in Los Angeles, where the jobs are.
test('toLocalDateOnly: an evening in Los Angeles is still that day, not tomorrow', () => {
  // 5:30 PM PST on Dec 14 is already Dec 15 in UTC.
  assert.equal(toLocalDateOnly(new Date('2026-12-15T01:30:00Z')), '2026-12-14');
  // Summer time: 6 PM PDT on Jul 1 is already Jul 2 in UTC.
  assert.equal(toLocalDateOnly(new Date('2026-07-02T01:00:00Z')), '2026-07-01');
});

test('toLocalDateOnly: morning in Los Angeles', () => {
  assert.equal(toLocalDateOnly(new Date('2026-12-14T16:00:00Z')), '2026-12-14');
});

test('toLocalDateOnly: an invalid date gives null', () => {
  assert.equal(toLocalDateOnly('not a date'), null);
});
