/**
 * One-time FSR-by-customer cleanup (spec §12). Development by default.
 *
 *   Dry run (default, writes nothing):     pnpm fsr:cleanup
 *   Apply (only after the owner approves): pnpm fsr:cleanup --apply
 *   Production (owner lifted the dev-only rule on 2026-12-08 for the release):
 *     add --confirm-production=hosannaElectric to either command. On production
 *     --apply needs S3 deletes ON, so reset FSRs lose their server data as approved.
 *
 *   A. Customers get their FSR form: 3 mapped ids, everyone else STANDARD.
 *   B. Job types get their programming flag; the unused "kore" type is deleted.
 *   C. The customer-based FSR rule runs on every job, completed ones included.
 *   D. Orphan FSR files in S3 (job gone, or job without an FSR) are listed and,
 *      with --apply, deleted (on dev the S3_DELETE_DISABLED guard skips them).
 *      Only the 8 owner-approved keys are ever deleted; any other orphan is listed
 *      and left alone (dev testing writes to the same bucket).
 *
 * Refuses production (hosannaElectric) without the confirm argument. Sends no notifications,
 * push messages or emails. The dry run computes the post-cleanup result in memory.
 *
 * The summary line ends with a verdict: MATCHES EXPECTED, DIFFERS FROM EXPECTED,
 * NO-OP (already applied), or BLOCKED (PROBLEMS found; exits 1, dry run included).
 */

require('../config/env');
const mongoose = require('mongoose');

// The dry run must not write anything, not even an index build or a new collection.
// Set before the models are compiled.
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

const connectDB = require('../config/db');
const Customer = require('../models/Customer');
const FsrDocument = require('../models/FsrDocument');
const FsrSignatureRequest = require('../models/FsrSignatureRequest');
const Job = require('../models/Job');
const JobType = require('../models/JobType');
const JobTypeSettings = require('../models/JobTypeSettings');
const { loadFsrRuleContext, syncFsrForJobs } = require('../services/FsrService');
const { listObjectKeys, deleteObject, fsrFolderPrefix } = require('../services/S3Service');
const {
  FSR_TEMPLATE,
  FSR_ACTION,
  isFsrTemplate,
  normalizeJobTypeKey,
  withCustomerTemplate,
  withJobTypeProgramming,
} = require('../services/fsrRules');
const C = require('./lib/fsrCleanupConfig');

const JOB_FIELDS = '_id title jobType customer customerName status';
const ACTION_ORDER = [
  FSR_ACTION.CREATE,
  FSR_ACTION.RESET,
  FSR_ACTION.REMOVE,
  FSR_ACTION.KEEP_SUBMITTED,
  FSR_ACTION.NONE,
];

function parseArgs(argv) {
  const known = ['--apply', C.PRODUCTION_CONFIRM_ARG];
  const unknown = argv.filter((arg) => !known.includes(arg));
  if (unknown.length) {
    throw new Error(
      `Unknown argument(s): ${unknown.join(' ')}. Usage: pnpm fsr:cleanup [--apply] [${C.PRODUCTION_CONFIRM_ARG}]`
    );
  }
  return { apply: argv.includes('--apply'), production: argv.includes(C.PRODUCTION_CONFIRM_ARG) };
}

async function connect() {
  await connectDB();
  // connectDB retries in the background on failure; wait until actually connected.
  if (mongoose.connection.readyState !== 1) {
    await new Promise((resolve, reject) => {
      mongoose.connection.once('connected', resolve);
      mongoose.connection.once('error', reject);
      setTimeout(() => reject(new Error('DB connection timed out')), 15000);
    });
  }
}

// ── Step A: customers ────────────────────────────────────────────────

function planCustomers(customers, problems) {
  const byId = new Map(customers.map((c) => [String(c._id), c]));
  const mapped = [];
  for (const [id, template] of Object.entries(C.CUSTOMER_FSR_TEMPLATES)) {
    const customer = byId.get(id);
    if (!customer) {
      problems.push(`mapped customer ${id} (${template}) does not exist`);
      continue;
    }
    mapped.push({ id, name: customer.name, from: customer.fsrTemplate, to: template });
  }
  const mappedIds = new Set(Object.keys(C.CUSTOMER_FSR_TEMPLATES));
  const others = customers.filter((c) => !mappedIds.has(String(c._id)));
  const missing = others.filter((c) => c.fsrTemplate === undefined);
  // Stored but not STANDARD on an unmapped customer: left as it is (only missing values
  // are backfilled), so the owner should know.
  const keptOther = others.filter(
    (c) => c.fsrTemplate !== undefined && c.fsrTemplate !== FSR_TEMPLATE.STANDARD
  );
  return { mapped, missing, keptOther };
}

function applyCustomersToCtx(ctx, step) {
  let next = ctx;
  for (const c of step.missing) next = withCustomerTemplate(next, c._id, FSR_TEMPLATE.STANDARD);
  for (const m of step.mapped) next = withCustomerTemplate(next, m.id, m.to);
  return next;
}

function printCustomers(step) {
  console.log('\n== A. Customers ==');
  for (const m of step.mapped) {
    const state = m.from === m.to ? 'unchanged' : `${m.from ?? '(none)'} → ${m.to}`;
    console.log(`  ${m.name} [${m.id}]: ${state}`);
  }
  console.log(`  ${step.missing.length} other customer(s) without a stored form → STANDARD`);
  for (const c of step.keptOther) {
    const note = isFsrTemplate(c.fsrTemplate) ? '' : ' (invalid value, read as STANDARD)';
    console.log(`  NOTE kept as stored: ${c.name} [${c._id}]: ${c.fsrTemplate}${note}`);
  }
}

async function writeCustomers(step) {
  // A backfill, not an edit: do not bump updatedAt on every customer.
  const backfill = await Customer.updateMany(
    { fsrTemplate: { $exists: false } },
    { $set: { fsrTemplate: FSR_TEMPLATE.STANDARD } },
    { timestamps: false }
  );
  console.log(`  customers backfilled to STANDARD: ${backfill.modifiedCount}`);
  for (const m of step.mapped) {
    const res = await Customer.updateOne({ _id: m.id }, { $set: { fsrTemplate: m.to } });
    console.log(`  ${m.name} [${m.id}] → ${m.to}: ${res.modifiedCount ? 'updated' : 'already set'}`);
  }
}

// ── Step B: job types ────────────────────────────────────────────────

function sanitizeRequirementRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => (typeof row?.label === 'string' ? row.label.trim() : ''))
    .filter(Boolean)
    .map((label) => ({ label }))
    .slice(0, 30);
}

function sanitizeProgrammingRequirements(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    newStartup: sanitizeRequirementRows(source.newStartup),
    existingStartup: sanitizeRequirementRows(source.existingStartup),
  };
}

function hasNoRequirements(reqs) {
  return !reqs.newStartup.length && !reqs.existingStartup.length;
}

// Same matching as the job-type usage count in jobs.js (DELETE /job-types/:id).
function countJobsOfType(normalizedName) {
  return Job.countDocuments({ $expr: { $eq: [{ $toLower: '$jobType' }, normalizedName] } });
}

async function planJobTypes(jobTypes, jobs, settings, problems) {
  const byKey = new Map();
  for (const type of jobTypes) {
    const key = normalizeJobTypeKey(type.normalizedName);
    if (byKey.has(key)) problems.push(`two job types share the key "${key}"; the rule cannot tell them apart`);
    byKey.set(key, type);
  }
  const defaults = sanitizeProgrammingRequirements(settings?.programmingDocumentRequirements);

  const flags = [];
  for (const [key, on] of Object.entries(C.JOB_TYPE_PROGRAMMING)) {
    const type = byKey.get(key);
    if (!type) {
      problems.push(`job type "${key}" does not exist`);
      continue;
    }
    const from = Boolean(type.isProgramming);
    // Mirrors the UI toggle (jobs.js PATCH /job-types/:id): turning programming on
    // fills empty programming document requirements with the global defaults.
    const copyDefaults =
      on &&
      !from &&
      hasNoRequirements(sanitizeProgrammingRequirements(type.programmingDocumentRequirements)) &&
      !hasNoRequirements(defaults);
    flags.push({ _id: type._id, key, name: type.name, from, to: on, copyDefaults });
  }

  const deletions = [];
  for (const key of C.JOB_TYPES_TO_DELETE) {
    const type = byKey.get(key);
    if (!type) {
      deletions.push({ key, name: key, missing: true });
      continue;
    }
    const usedInDb = await countJobsOfType(type.normalizedName);
    const usedInList = jobs.filter((job) => normalizeJobTypeKey(job.jobType) === key).length;
    const usage = Math.max(usedInDb, usedInList);
    if (usage > 0) problems.push(`job type "${type.name}" is used by ${usage} job(s); it cannot be deleted`);
    deletions.push({ _id: type._id, key, name: type.name, normalizedName: type.normalizedName, usage });
  }
  return { flags, deletions, defaults };
}

function applyJobTypesToCtx(ctx, step) {
  let next = ctx;
  for (const f of step.flags) next = withJobTypeProgramming(next, f.key, f.to);
  for (const d of step.deletions) if (!d.missing) next = withJobTypeProgramming(next, d.key, null);
  return next;
}

function printJobTypes(step) {
  console.log('\n== B. Job types ==');
  for (const f of step.flags) {
    const state =
      f.from === f.to
        ? `programming ${f.to ? 'on' : 'off'} (unchanged)`
        : `programming ${f.from ? 'on' : 'off'} → ${f.to ? 'on' : 'off'}`;
    const extra = f.copyDefaults ? ' + programming document defaults copied' : '';
    console.log(`  ${f.name}: ${state}${extra}`);
  }
  for (const d of step.deletions) {
    if (d.missing) console.log(`  ${d.name}: already deleted`);
    else console.log(`  ${d.name}: delete (used by ${d.usage} job(s))`);
  }
  console.log('  electrical and any other type: untouched');
}

async function writeJobTypes(step) {
  for (const f of step.flags) {
    if (f.from === f.to) continue;
    const $set = { isProgramming: f.to };
    if (f.copyDefaults) $set.programmingDocumentRequirements = step.defaults;
    await JobType.updateOne({ _id: f._id }, { $set });
    console.log(`  ${f.name}: programming ${f.to ? 'on' : 'off'}${f.copyDefaults ? ' (defaults copied)' : ''}`);
  }
  for (const d of step.deletions) {
    if (d.missing) continue;
    // Checked again right before the delete: a job may have been created meanwhile.
    const usage = await countJobsOfType(d.normalizedName);
    if (usage > 0) {
      throw new Error(`job type "${d.name}" is now used by ${usage} job(s); not deleted. Stopped after step B flags.`);
    }
    await JobType.deleteOne({ _id: d._id });
    console.log(`  ${d.name}: deleted`);
  }
}

// ── Step C: per-job report ───────────────────────────────────────────

function customerLabel(job, customerNameById) {
  const id = job.customer ? String(job.customer) : '';
  return customerNameById.get(id) || job.customerName || '(no customer)';
}

function printJobLines(entries, customerNameById) {
  console.log('\n== C. Jobs (customer | jobType | status | action from→to) ==');
  // Report from the plan, never from entry.fsrDoc (stale after an apply).
  const rows = entries.map(({ job, plan }) => ({
    order: ACTION_ORDER.indexOf(plan.action),
    customer: customerLabel(job, customerNameById),
    jobType: job.jobType || '(none)',
    status: job.status || '(none)',
    change: `${plan.action} ${plan.fromTemplate || 'none'}→${plan.toTemplate || 'none'}`,
    id: String(job._id),
  }));
  rows.sort(
    (a, b) =>
      a.order - b.order ||
      a.customer.localeCompare(b.customer) ||
      a.jobType.localeCompare(b.jobType) ||
      a.id.localeCompare(b.id)
  );
  const width = (key) => Math.max(...rows.map((r) => r[key].length), 0);
  const [wc, wt, ws] = [width('customer'), width('jobType'), width('status')];
  for (const r of rows) {
    console.log(
      `  ${r.customer.padEnd(wc)} | ${r.jobType.padEnd(wt)} | ${r.status.padEnd(ws)} | ${r.change}  [${r.id}]`
    );
  }
}

// ── Step D: orphan FSR files ─────────────────────────────────────────

async function listFsrKeys() {
  return (await listObjectKeys('jobs/')).filter((key) => key.includes('/fsr/'));
}

// In a dry run, the jobs that have an FSR after the plan.
function jobIdsWithFsrAfterPlan(entries) {
  const ids = new Set();
  for (const { job, fsrDoc, plan } of entries) {
    if (plan.action === FSR_ACTION.CREATE || (fsrDoc && plan.action !== FSR_ACTION.REMOVE)) {
      ids.add(String(job._id));
    }
  }
  return ids;
}

// What the plan's resets and removals delete with their FSR: the S3 files under
// jobs/<id>/fsr/ and the FSR's signature requests (spec: server data goes with the FSR).
async function printServerDataToDelete(entries) {
  const doomed = entries.filter(
    ({ fsrDoc, plan }) => fsrDoc && (plan.action === FSR_ACTION.RESET || plan.action === FSR_ACTION.REMOVE)
  );
  console.log('\n== Server data deleted with reset/removed FSRs ==');
  let files = 0;
  let requests = 0;
  for (const { job, fsrDoc, plan } of doomed) {
    const [keys, requestCount] = await Promise.all([
      listObjectKeys(fsrFolderPrefix(job._id)),
      FsrSignatureRequest.countDocuments({ fsrDocument: fsrDoc._id }),
    ]);
    files += keys.length;
    requests += requestCount;
    console.log(
      `  [${job._id}] ${plan.action} · FSR ${fsrDoc.status} · ${keys.length} file(s) · ${requestCount} signature request(s)`
    );
    for (const key of keys) console.log(`      ${key}`);
  }
  console.log(`  total: ${doomed.length} FSR(s), ${files} file(s), ${requests} signature request(s)`);
}

function printOrphans(title, orphans) {
  const { toDelete, notApproved } = C.splitOrphansByApproval(orphans);
  console.log(`\n== ${title} ==`);
  for (const key of toDelete) console.log(`  ${key}`);
  if (notApproved.length) {
    console.log('  Not on the approved list (left alone):');
    for (const key of notApproved) console.log(`    ${key}`);
  }
  return { toDelete, notApproved };
}

function printSummary(label, summary, problems = []) {
  console.log(`${label}${JSON.stringify(summary)} ${C.planVerdict(summary, { problems })}`);
}

// ── Main ─────────────────────────────────────────────────────────────

// Returns the process exit code: 1 when the dry run found PROBLEMS (BLOCKED).
async function run({ apply, production }) {
  console.log(
    `[fsr:cleanup] database "${mongoose.connection.name}"${production ? ' (PRODUCTION)' : ''} — ` +
      `${apply ? 'APPLY' : 'DRY RUN (writes nothing)'}`
  );

  // Before any write (and any read): dev shares prod's S3 bucket; prod must delete for real.
  try {
    C.assertS3ModeForApply(process.env, { production });
  } catch (err) {
    if (apply) throw err;
    console.log(`WARNING: --apply would refuse to run: ${err.message}`);
  }

  const [customers, jobTypes, settings, jobs, fsrDocCount] = await Promise.all([
    Customer.find({}).select('name fsrTemplate').lean(),
    JobType.find({}).select('name normalizedName isProgramming programmingDocumentRequirements').lean(),
    JobTypeSettings.findOne({ key: 'global' }).select('programmingDocumentRequirements').lean(),
    Job.find({}).select(JOB_FIELDS).lean(),
    FsrDocument.countDocuments({}),
  ]);
  const customerNameById = new Map(customers.map((c) => [String(c._id), c.name]));

  const problems = [];
  const customerStep = planCustomers(customers, problems);
  const jobTypeStep = await planJobTypes(jobTypes, jobs, settings, problems);
  printCustomers(customerStep);
  printJobTypes(jobTypeStep);

  // Step C on the post-cleanup rule context, computed in memory: writes nothing.
  const ctx = applyJobTypesToCtx(
    applyCustomersToCtx(await loadFsrRuleContext(), customerStep),
    jobTypeStep
  );
  const { entries, summary } = await syncFsrForJobs(jobs, { dryRun: true, ctx });
  printJobLines(entries, customerNameById);
  const fsrAfter = jobIdsWithFsrAfterPlan(entries);
  const fsrDocsWithoutJob = fsrDocCount - entries.filter((e) => e.fsrDoc).length;
  console.log(`\n  ${jobs.length} jobs; FSRs now ${fsrDocCount}, after the plan ${fsrAfter.size + fsrDocsWithoutJob}`);
  if (fsrDocsWithoutJob) console.log(`  NOTE ${fsrDocsWithoutJob} FSR document(s) belong to no existing job (left as they are)`);

  if (problems.length) {
    console.log('\n== PROBLEMS (--apply aborts before any write) ==');
    for (const p of problems) console.log(`  ${p}`);
  }

  if (!apply) {
    await printServerDataToDelete(entries);
    const orphans = C.findOrphanFsrKeys(await listFsrKeys(), {
      existingJobIds: new Set(jobs.map((job) => String(job._id))),
      jobIdsWithFsr: fsrAfter,
    });
    const { toDelete } = printOrphans('D. Orphan FSR files (would be deleted)', orphans);
    console.log('\nDRY RUN: nothing was written. Re-run with --apply only after the owner approves.');
    printSummary('', summary, problems);
    console.log(`${toDelete.length} approved orphan FSR files to delete (approved list: ${C.APPROVED_ORPHAN_KEYS.length})`);
    if (problems.length) {
      console.log('BLOCKED: --apply would abort before any write. Fix the PROBLEMS above first.');
      return 1;
    }
    return 0;
  }

  // ── Apply: every check passes before the first write ──
  if (problems.length) {
    printSummary('Plan: ', summary, problems);
    throw new Error(`Aborted before any write: ${problems.join('; ')}`);
  }
  if (!C.canApplyPlan(summary)) {
    printSummary('Plan: ', summary);
    throw new Error('Aborted before any write: the plan is neither the approved one nor a no-op re-run.');
  }

  console.log('\n== Applying A. Customers ==');
  await writeCustomers(customerStep);
  console.log('\n== Applying B. Job types ==');
  await writeJobTypes(jobTypeStep);
  console.log('\n== Applying C. FSR rule (fresh rule context) ==');
  // What is applied must be what was shown: re-plan from the database as written by A/B.
  const freshCtx = await loadFsrRuleContext();
  const replanned = await syncFsrForJobs(jobs, { dryRun: true, ctx: freshCtx });
  if (JSON.stringify(replanned.summary) !== JSON.stringify(summary)) {
    throw new Error(
      `Stopped after steps A/B: the plan from the database ${JSON.stringify(replanned.summary)} ` +
        `differs from the dry-run plan ${JSON.stringify(summary)}. No FSR was changed.`
    );
  }
  await syncFsrForJobs(jobs, { ctx: freshCtx });

  // Keys first, then the database: a job created meanwhile is never treated as gone.
  const fsrKeys = await listFsrKeys();
  const [jobIdsNow, fsrJobIdsNow] = await Promise.all([Job.distinct('_id'), FsrDocument.distinct('job')]);
  const orphans = C.findOrphanFsrKeys(fsrKeys, {
    existingJobIds: new Set(jobIdsNow.map(String)),
    jobIdsWithFsr: new Set(fsrJobIdsNow.map(String)),
  });
  const { toDelete, notApproved } = C.splitOrphansByApproval(orphans);
  console.log('\n== Applying D. Orphan FSR files (approved list only) ==');
  for (const key of toDelete) {
    const { skipped } = await deleteObject(key);
    console.log(`  ${key}  ${skipped ? 'skipped (S3_DELETE_DISABLED)' : 'deleted'}`);
  }
  for (const key of notApproved) console.log(`  ${key}  left alone (not approved)`);

  // The apply summary is the plan; the truth afterwards comes from a fresh dry run.
  const after = await syncFsrForJobs(await Job.find({}).select(JOB_FIELDS).lean(), { dryRun: true });
  console.log('\nApplied plan:');
  printSummary('', summary);
  console.log(`After apply (fresh dry run): ${JSON.stringify(after.summary)}`);
  console.log(`${toDelete.length} approved orphan FSR files handled; ${notApproved.length} other orphan(s) left alone`);
  return 0;
}

(async () => {
  let exitCode = 0;
  try {
    const args = parseArgs(process.argv.slice(2));
    await connect();
    C.assertDatabaseAllowed(mongoose.connection.name, { production: args.production });
    exitCode = await run(args);
  } catch (err) {
    console.error(`[fsr:cleanup] ${err.message}`);
    exitCode = 1;
  } finally {
    await mongoose.disconnect().catch(() => {});
    process.exit(exitCode);
  }
})();
