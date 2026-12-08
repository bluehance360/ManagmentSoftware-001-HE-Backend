// Pure configuration and helpers for the one-time FSR-by-customer cleanup
// (src/scripts/fsrByCustomerCleanup.js, spec §12). No DB, no S3, no Mongoose.

const PROD_DB_NAME = 'hosannaElectric';

// The cleanup is dev-only (owner's instruction of 2026-12-04) unless production is confirmed.
function assertNotProduction(dbName) {
  if (typeof dbName !== 'string' || !dbName.trim()) {
    throw new Error('Refusing to run: could not determine the database name.');
  }
  if (dbName.trim().toLowerCase() === PROD_DB_NAME.toLowerCase()) {
    throw new Error(
      `Refusing to run: the FSR cleanup is dev-only (database ${PROD_DB_NAME}) unless you pass ${PRODUCTION_CONFIRM_ARG}.`
    );
  }
}

// Production runs only with this exact argument (owner lifted the dev-only rule on
// 2026-12-08 for the release). Without it, production is refused as before.
const PRODUCTION_CONFIRM_ARG = `--confirm-production=${PROD_DB_NAME}`;

// Dev always; production only with the confirm argument; the argument on any
// other database is refused too, so it can't be passed by habit.
function assertDatabaseAllowed(dbName, { production = false } = {}) {
  if (!production) {
    assertNotProduction(dbName);
    return;
  }
  if (typeof dbName !== 'string' || !dbName.trim()) {
    throw new Error('Refusing to run: could not determine the database name.');
  }
  if (dbName.trim() !== PROD_DB_NAME) {
    throw new Error(`Refusing to run: ${PRODUCTION_CONFIRM_ARG} was given but the database is "${dbName}", not ${PROD_DB_NAME}.`);
  }
}

// --apply resets FSRs (which deletes their S3 folders) and deletes orphan files, and dev
// shares prod's bucket: refuse unless the S3 delete guard is on. Same rule as
// S3Service.isS3DeleteDisabled (exact string "true"); not required here to stay pure.
function assertS3DeletesDisabled(env) {
  if (!env || env.S3_DELETE_DISABLED !== 'true') {
    throw new Error('Aborted before any write: S3_DELETE_DISABLED must be true for this dev-only cleanup.');
  }
}

// The S3 rule for --apply. Dev shares prod's bucket, so dev needs deletes OFF.
// Production needs them ON: the owner approved deleting the server data of reset or
// removed FSRs and the approved orphan files.
function assertS3ModeForApply(env, { production = false } = {}) {
  if (!production) {
    assertS3DeletesDisabled(env);
    return;
  }
  if (env && env.S3_DELETE_DISABLED === 'true') {
    throw new Error('Aborted before any write: on production S3_DELETE_DISABLED must not be "true" (approved server data would be left behind).');
  }
}

// Customer id → FSR template. Every other customer gets STANDARD.
const CUSTOMER_FSR_TEMPLATES = {
  '69af2bc4caf6a86af8a46c85': 'KORE', // Kore Logix, LLC
  '6b0f45b193e4c8761344137e': 'WATTSTOPPER', // Legrand/Wattstopper
  '6ab53da7802ab40f89869594': 'LEVITON_EXTERNAL', // Leviton Manufacturing Co., Inc.
};

// Keys are JobType.normalizedName. "electrical" is deliberately absent (untouched).
const JOB_TYPE_PROGRAMMING = {
  wattstopper: true,
  nlight: true,
  lutron: true,
  leviton: true,
  crestron: true,
  'title 24': false,
};

const JOB_TYPES_TO_DELETE = ['kore'];

const EXPECTED_PLAN = { create: 6, reset: 6, remove: 0, keptSubmitted: 0, unchanged: 14 };
const EXPECTED_ORPHAN_FILES = 8;

// The orphan files the owner approved deleting (2026-12-04): test uploads under two jobs
// that exist in neither database. Nothing else is ever deleted as an orphan: dev testing
// uses the same bucket, so new keys may look orphaned without being approved.
const APPROVED_ORPHAN_KEYS = [
  'jobs/6a0eeda37d94c762b40c6e64/fsr/1779426256617-tp4702ja-church-planting-certificate.png',
  'jobs/6a0eeda37d94c762b40c6e64/fsr/1779426265357-x2nalkj7-sample.png',
  'jobs/6a0eeda37d94c762b40c6e64/fsr/1779426290409-2vzju3wp-39635.jpg',
  'jobs/6a0eeda37d94c762b40c6e64/fsr/1779426296492-lm43gy2m-39654.jpg',
  'jobs/6b03d14e994a213c427f24f9/fsr/1795412350108-c9s4q4t7-Bluehance360_LLP_Mail_-_Estate_Litigation_Page.pdf',
  'jobs/6b03d14e994a213c427f24f9/fsr/1795412993817-v8sghg6e-Epoq-Lepidoptera.ogg',
  'jobs/6b03d14e994a213c427f24f9/fsr/1795413012015-3880ntsm-Copy_of_DSCF1224_1_copy_1_.avif',
  'jobs/6b03d14e994a213c427f24f9/fsr/1795413120239-k6utbkwg-fruitfulness-missing-videos.csv',
];

function splitOrphansByApproval(orphanKeys) {
  const approved = new Set(APPROVED_ORPHAN_KEYS);
  const keys = Array.isArray(orphanKeys) ? orphanKeys : [];
  return {
    toDelete: keys.filter((key) => approved.has(key)),
    notApproved: keys.filter((key) => !approved.has(key)),
  };
}

const FSR_KEY_RE = /^jobs\/([0-9a-fA-F]{24})\/fsr\/.+$/;

// Keys under jobs/<id>/fsr/ whose job doesn't exist, or exists but has no FSR.
// Keys of any other shape (other folders, odd ids) are never returned.
function findOrphanFsrKeys(keys, { existingJobIds, jobIdsWithFsr }) {
  return (Array.isArray(keys) ? keys : []).filter((key) => {
    const match = typeof key === 'string' ? FSR_KEY_RE.exec(key) : null;
    if (!match) return false;
    const jobId = match[1].toLowerCase();
    return !existingJobIds.has(jobId) || !jobIdsWithFsr.has(jobId);
  });
}

function matchesExpectedPlan(summary) {
  return Object.keys(EXPECTED_PLAN).every((key) => summary && summary[key] === EXPECTED_PLAN[key]);
}

// A re-run after a successful apply: nothing to create, reset or remove.
function isNoOpPlan(summary) {
  return Boolean(summary) && summary.create + summary.reset + summary.remove === 0;
}

// --apply only proceeds on the approved plan, or on a plan that changes no FSR.
function canApplyPlan(summary) {
  return matchesExpectedPlan(summary) || isNoOpPlan(summary);
}

const PLAN_VERDICT = {
  MATCHES: 'MATCHES EXPECTED',
  DIFFERS: 'DIFFERS FROM EXPECTED',
  NO_OP: 'NO-OP (already applied)',
  BLOCKED: 'BLOCKED',
};

// The label printed after the plan summary. PROBLEMS make --apply abort, so they win.
function planVerdict(summary, { problems = [] } = {}) {
  if (problems && problems.length) return PLAN_VERDICT.BLOCKED;
  if (matchesExpectedPlan(summary)) return PLAN_VERDICT.MATCHES;
  if (isNoOpPlan(summary)) return PLAN_VERDICT.NO_OP;
  return PLAN_VERDICT.DIFFERS;
}

module.exports = {
  PROD_DB_NAME,
  PRODUCTION_CONFIRM_ARG,
  assertNotProduction,
  assertDatabaseAllowed,
  assertS3DeletesDisabled,
  assertS3ModeForApply,
  APPROVED_ORPHAN_KEYS,
  splitOrphansByApproval,
  CUSTOMER_FSR_TEMPLATES,
  JOB_TYPE_PROGRAMMING,
  JOB_TYPES_TO_DELETE,
  EXPECTED_PLAN,
  EXPECTED_ORPHAN_FILES,
  findOrphanFsrKeys,
  matchesExpectedPlan,
  isNoOpPlan,
  canApplyPlan,
  PLAN_VERDICT,
  planVerdict,
};
