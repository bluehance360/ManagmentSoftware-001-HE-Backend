// Pure configuration and helpers for the one-time FSR-by-customer cleanup
// (src/scripts/fsrByCustomerCleanup.js, spec §12). No DB, no S3, no Mongoose.

const PROD_DB_NAME = 'hosannaElectric';

// The cleanup is dev-only (owner's instruction of 2026-12-04).
function assertNotProduction(dbName) {
  if (typeof dbName !== 'string' || !dbName.trim()) {
    throw new Error('Refusing to run: could not determine the database name.');
  }
  if (dbName.trim().toLowerCase() === PROD_DB_NAME.toLowerCase()) {
    throw new Error(`Refusing to run: the FSR cleanup is dev-only (database ${PROD_DB_NAME}).`);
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
  assertNotProduction,
  assertS3DeletesDisabled,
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
