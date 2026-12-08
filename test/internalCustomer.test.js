const test = require('node:test');
const assert = require('node:assert/strict');
const { INTERNAL_CUSTOMER_NAME, internalJobsFilter, customerJobsQuery } = require('../src/utils/internalCustomer');
const { ensureInternalCustomer, ensureInternalCustomerWithRetry } = require('../src/services/InternalCustomerService');

const ids = ['c-internal'];

test('internal customer name', () => {
  assert.equal(INTERNAL_CUSTOMER_NAME, 'Hosanna Electric (Internal)');
});

test('internalJobsFilter: true → only internal jobs', () => {
  assert.deepEqual(internalJobsFilter('true', ids), { customer: { $in: ids } });
});
test('internalJobsFilter: false → everything but internal jobs', () => {
  assert.deepEqual(internalJobsFilter('false', ids), { customer: { $nin: ids } });
});
test('internalJobsFilter: true with no internal customer yet → matches no job', () => {
  assert.deepEqual(internalJobsFilter('true', []), { customer: { $in: [] } });
});
test('internalJobsFilter: missing or junk value → no filter', () => {
  assert.deepEqual(internalJobsFilter(undefined, ids), {});
  assert.deepEqual(internalJobsFilter('maybe', ids), {});
  assert.deepEqual(internalJobsFilter('', ids), {});
});

test('customerJobsQuery: ordinary customer → linked jobs plus old unlinked jobs with the same name', () => {
  assert.deepEqual(customerJobsQuery({ _id: 'c-kore', name: 'Kore Logix' }), {
    $or: [
      { customer: 'c-kore' },
      { customerName: 'Kore Logix', customer: { $exists: false } },
    ],
  });
});
test('customerJobsQuery: internal customer → only jobs really linked to it, whatever its name', () => {
  assert.deepEqual(customerJobsQuery({ _id: 'c-internal', name: 'Hosanna Electric', isInternal: true }), {
    customer: 'c-internal',
  });
});

// Stand-in for the Customer model: records every call instead of hitting a database.
function fakeCustomerModel({ initial = null, upsertError } = {}) {
  const calls = [];
  const existing = { _id: 'c-internal', name: 'Renamed by an admin', isInternal: true };
  let findCount = 0;
  return {
    calls,
    existing,
    async createIndexes() {
      calls.push('createIndexes');
    },
    async findOne(filter) {
      calls.push({ findOne: filter });
      findCount += 1;
      return findCount === 1 ? initial : existing;
    },
    async findOneAndUpdate(filter, update, options) {
      calls.push({ filter, update, options });
      if (upsertError) throw upsertError;
      return existing;
    },
  };
}

test('ensureInternalCustomer: already there → returned as is, nothing written', async () => {
  const model = fakeCustomerModel({ initial: { _id: 'c-internal', isInternal: true } });
  const doc = await ensureInternalCustomer(model);
  assert.equal(doc._id, 'c-internal');
  assert.deepEqual(model.calls, ['createIndexes', { findOne: { isInternal: true } }]);
});

test('ensureInternalCustomer: builds the one-internal-customer index before anything else', async () => {
  const model = fakeCustomerModel();
  await ensureInternalCustomer(model);
  assert.equal(model.calls[0], 'createIndexes');
});

test('ensureInternalCustomer: none yet → creates it, setting name and form only on insert', async () => {
  const model = fakeCustomerModel();
  const doc = await ensureInternalCustomer(model);
  assert.equal(doc, model.existing);
  const { filter, update, options } = model.calls[2];
  assert.deepEqual(filter, { isInternal: true });
  assert.deepEqual(update, { $setOnInsert: { name: 'Hosanna Electric (Internal)', fsrTemplate: 'STANDARD' } });
  assert.equal(options.upsert, true);
});

test('ensureInternalCustomer: another server created it first (duplicate key) → returns that one', async () => {
  const model = fakeCustomerModel({ upsertError: Object.assign(new Error('E11000 duplicate key'), { code: 11000 }) });
  const doc = await ensureInternalCustomer(model);
  assert.equal(doc, model.existing);
  assert.deepEqual(model.calls[3], { findOne: { isInternal: true } });
});

test('ensureInternalCustomer: any other error is passed on', async () => {
  const model = fakeCustomerModel({ upsertError: new Error('connection lost') });
  await assert.rejects(ensureInternalCustomer(model), /connection lost/);
});

function quietLog() {
  const lines = { warn: [], error: [] };
  return { lines, warn: (...a) => lines.warn.push(a.join(' ')), error: (...a) => lines.error.push(a.join(' ')) };
}

test('ensureInternalCustomerWithRetry: fails twice, then succeeds → retries with growing waits', async () => {
  let calls = 0;
  const waits = [];
  const log = quietLog();
  const result = await ensureInternalCustomerWithRetry({
    ensure: async () => {
      calls += 1;
      if (calls < 3) throw new Error('db blip');
      return 'customer';
    },
    sleep: async (ms) => waits.push(ms),
    log,
  });
  assert.equal(result, 'customer');
  assert.equal(calls, 3);
  assert.deepEqual(waits, [5000, 10000]);
  assert.equal(log.lines.warn.length, 2);
  assert.equal(log.lines.error.length, 0);
});

test('ensureInternalCustomerWithRetry: keeps failing → gives up after the last try, logs an error, never throws', async () => {
  let calls = 0;
  const waits = [];
  const log = quietLog();
  const result = await ensureInternalCustomerWithRetry({
    ensure: async () => {
      calls += 1;
      throw new Error('db down');
    },
    sleep: async (ms) => waits.push(ms),
    log,
  });
  assert.equal(result, null);
  assert.equal(calls, 10);
  // Waits double from 5s and stop growing at 5 minutes.
  assert.deepEqual(waits, [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000, 300000]);
  assert.equal(log.lines.error.length, 1);
  assert.match(log.lines.error[0], /db down/);
});

// ── Jobs page "Customer" filter ──
const { withCustomerJobsFilter } = require('../src/utils/internalCustomer');

test('withCustomerJobsFilter: same jobs as the customer page, ANDed with the other filters', () => {
  const acme = { _id: 'c-acme', name: 'Acme', isInternal: false };
  const base = { status: 'ASSIGNED', customer: { $nin: ids } };
  assert.deepEqual(withCustomerJobsFilter(base, acme), {
    status: 'ASSIGNED',
    customer: { $nin: ids },
    $and: [customerJobsQuery(acme)],
  });
  // A technician's own $or and an earlier $and are kept.
  const tech = { $or: [{ assignedTechnician: 't1' }], $and: [{ x: 1 }] };
  assert.deepEqual(withCustomerJobsFilter(tech, acme), {
    $or: [{ assignedTechnician: 't1' }],
    $and: [{ x: 1 }, customerJobsQuery(acme)],
  });
  assert.deepEqual(base, { status: 'ASSIGNED', customer: { $nin: ids } }, 'input not changed');
});

test('withCustomerJobsFilter: unknown customer → no jobs', () => {
  assert.deepEqual(withCustomerJobsFilter({}, null), { $and: [{ _id: { $exists: false } }] });
});
