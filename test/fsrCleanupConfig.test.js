const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/scripts/lib/fsrCleanupConfig');

test('refuses production, allows development', () => {
  assert.throws(() => C.assertNotProduction('hosannaElectric'), /dev-only/);
  assert.doesNotThrow(() => C.assertNotProduction('development'));
});
test('orphan keys: missing job or job without FSR; never other folders', () => {
  const keys = ['jobs/aaaaaaaaaaaaaaaaaaaaaaaa/fsr/1.png', 'jobs/bbbbbbbbbbbbbbbbbbbbbbbb/fsr/2.png',
    'jobs/cccccccccccccccccccccccc/fsr/3.png', 'jobs/cccccccccccccccccccccccc/documents/4.pdf'];
  const out = C.findOrphanFsrKeys(keys, {
    existingJobIds: new Set(['bbbbbbbbbbbbbbbbbbbbbbbb', 'cccccccccccccccccccccccc']),
    jobIdsWithFsr: new Set(['cccccccccccccccccccccccc']),
  });
  assert.deepEqual(out, ['jobs/aaaaaaaaaaaaaaaaaaaaaaaa/fsr/1.png', 'jobs/bbbbbbbbbbbbbbbbbbbbbbbb/fsr/2.png']);
});
test('mapping and expectations match the approved spec', () => {
  assert.deepEqual(C.CUSTOMER_FSR_TEMPLATES, {
    '69af2bc4caf6a86af8a46c85': 'KORE', '6b0f45b193e4c8761344137e': 'WATTSTOPPER',
    '6ab53da7802ab40f89869594': 'LEVITON_EXTERNAL' });
  assert.deepEqual(C.EXPECTED_PLAN, { create: 6, reset: 6, remove: 0, keptSubmitted: 0, unchanged: 14 });
});
test('refuses production in any case and an unknown database name', () => {
  assert.throws(() => C.assertNotProduction('HOSANNAELECTRIC'), /dev-only/);
  assert.throws(() => C.assertNotProduction(undefined), /database name/);
  assert.throws(() => C.assertNotProduction(''), /database name/);
});
test('apply gate: only the approved plan or a re-run that changes no FSR', () => {
  assert.equal(C.canApplyPlan({ ...C.EXPECTED_PLAN, changedOnFinishedJobs: 6 }), true);
  assert.equal(C.canApplyPlan({ create: 0, reset: 0, remove: 0, keptSubmitted: 0, unchanged: 26, changedOnFinishedJobs: 0 }), true);
  assert.equal(C.canApplyPlan({ ...C.EXPECTED_PLAN, create: 7 }), false);
  assert.equal(C.canApplyPlan({ create: 0, reset: 0, remove: 1, keptSubmitted: 0, unchanged: 25 }), false);
  assert.equal(C.canApplyPlan(undefined), false);
});
test('--apply needs the S3 delete guard on', () => {
  assert.doesNotThrow(() => C.assertS3DeletesDisabled({ S3_DELETE_DISABLED: 'true' }));
  assert.throws(() => C.assertS3DeletesDisabled({}), /S3_DELETE_DISABLED/);
  assert.throws(() => C.assertS3DeletesDisabled({ S3_DELETE_DISABLED: 'false' }), /S3_DELETE_DISABLED/);
  assert.throws(() => C.assertS3DeletesDisabled({ S3_DELETE_DISABLED: 'TRUE' }), /S3_DELETE_DISABLED/);
});
test('verdict: BLOCKED on problems, else matches / no-op / differs', () => {
  const noOp = { create: 0, reset: 0, remove: 0, keptSubmitted: 0, unchanged: 26, changedOnFinishedJobs: 0 };
  assert.equal(C.planVerdict({ ...C.EXPECTED_PLAN, changedOnFinishedJobs: 6 }), 'MATCHES EXPECTED');
  assert.equal(C.planVerdict(noOp), 'NO-OP (already applied)');
  assert.equal(C.planVerdict(noOp, { problems: [] }), 'NO-OP (already applied)');
  assert.equal(C.planVerdict({ ...C.EXPECTED_PLAN, create: 7 }), 'DIFFERS FROM EXPECTED');
  assert.equal(C.planVerdict(undefined), 'DIFFERS FROM EXPECTED');
  const problems = ['job type "kore" is used by 1 job(s); it cannot be deleted'];
  assert.equal(C.planVerdict(C.EXPECTED_PLAN, { problems }), 'BLOCKED');
  assert.equal(C.planVerdict(noOp, { problems }), 'BLOCKED');
  assert.equal(C.planVerdict({ ...C.EXPECTED_PLAN, create: 7 }, { problems }), 'BLOCKED');
});
test('production needs the exact confirm flag, and the flag needs production', () => {
  assert.equal(C.PRODUCTION_CONFIRM_ARG, '--confirm-production=hosannaElectric');
  assert.throws(() => C.assertDatabaseAllowed('hosannaElectric', { production: false }), /--confirm-production=hosannaElectric/);
  assert.doesNotThrow(() => C.assertDatabaseAllowed('hosannaElectric', { production: true }));
  assert.throws(() => C.assertDatabaseAllowed('development', { production: true }), /not hosannaElectric/);
  assert.doesNotThrow(() => C.assertDatabaseAllowed('development', { production: false }));
  assert.throws(() => C.assertDatabaseAllowed('', { production: true }), /database name/);
});
test('S3 rule for --apply: dev needs deletes off, production needs them on', () => {
  assert.doesNotThrow(() => C.assertS3ModeForApply({ S3_DELETE_DISABLED: 'true' }, { production: false }));
  assert.throws(() => C.assertS3ModeForApply({}, { production: false }), /S3_DELETE_DISABLED must be true/);
  assert.doesNotThrow(() => C.assertS3ModeForApply({ S3_DELETE_DISABLED: 'false' }, { production: true }));
  assert.doesNotThrow(() => C.assertS3ModeForApply({}, { production: true }));
  assert.throws(() => C.assertS3ModeForApply({ S3_DELETE_DISABLED: 'true' }, { production: true }), /must not be "true"/);
});
test('only the 8 owner-approved orphan files are ever deleted', () => {
  assert.equal(C.APPROVED_ORPHAN_KEYS.length, 8);
  const extra = 'jobs/dddddddddddddddddddddddd/fsr/dev-test.png';
  const { toDelete, notApproved } = C.splitOrphansByApproval([C.APPROVED_ORPHAN_KEYS[0], extra]);
  assert.deepEqual(toDelete, [C.APPROVED_ORPHAN_KEYS[0]]);
  assert.deepEqual(notApproved, [extra]);
  assert.deepEqual(C.splitOrphansByApproval(undefined), { toDelete: [], notApproved: [] });
});
