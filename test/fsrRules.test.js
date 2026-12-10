const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/services/fsrRules');

const ctx = {
  programmingByTypeKey: new Map([['crestron', true], ['lutron', true], ['title 24', false]]),
  fsrTemplateByCustomerId: new Map([['c-kore', 'KORE'], ['c-sci', 'STANDARD'], ['c-legacy', undefined]]),
};

test('normalizeJobTypeKey trims, collapses and lowercases', () => {
  assert.equal(R.normalizeJobTypeKey('  Title   24 '), 'title 24');
});
test('non-programming job type → no FSR', () => {
  assert.equal(R.desiredFsrTemplateForJob({ jobType: 'Title 24', customer: 'c-kore' }, ctx), null);
});
test('unknown/deleted job type → no FSR', () => {
  assert.equal(R.desiredFsrTemplateForJob({ jobType: 'Kore', customer: 'c-kore' }, ctx), null);
});
test('programming job → customer form, case/space-insensitive type match', () => {
  assert.equal(R.desiredFsrTemplateForJob({ jobType: '  Crestron ', customer: 'c-kore' }, ctx), 'KORE');
  assert.equal(R.desiredFsrTemplateForJob({ jobType: 'CRESTRON', customer: { _id: 'c-kore' } }, ctx), 'KORE');
});
test('missing/invalid customer form or no customer → STANDARD', () => {
  assert.equal(R.desiredFsrTemplateForJob({ jobType: 'Lutron', customer: 'c-legacy' }, ctx), 'STANDARD');
  assert.equal(R.desiredFsrTemplateForJob({ jobType: 'Lutron', customer: null }, ctx), 'STANDARD');
});
test('planFsrChange covers every row of spec §6', () => {
  assert.equal(R.planFsrChange(null, 'KORE').action, 'create');
  assert.equal(R.planFsrChange(null, null).action, 'none');
  assert.deepEqual(R.planFsrChange({ status: 'NOT_STARTED', templateKey: 'WATTSTOPPER' }, 'STANDARD'),
    { action: 'reset', fromTemplate: 'WATTSTOPPER', toTemplate: 'STANDARD' });
  assert.equal(R.planFsrChange({ status: 'IN_PROGRESS', templateKey: 'STANDARD' }, null).action, 'remove');
  assert.equal(R.planFsrChange({ status: 'SUBMITTED', templateKey: 'WATTSTOPPER' }, 'STANDARD').action, 'keep_submitted');
  assert.equal(R.planFsrChange({ status: 'SUBMITTED', templateKey: 'WATTSTOPPER' }, null).action, 'keep_submitted');
  assert.equal(R.planFsrChange({ status: 'IN_PROGRESS', templateKey: 'KORE' }, 'KORE').action, 'none');
});
test('ctx overrides do not mutate and deleted type means no FSR', () => {
  const c2 = R.withCustomerTemplate(ctx, 'c-sci', 'WATTSTOPPER');
  assert.equal(R.desiredFsrTemplateForJob({ jobType: 'Lutron', customer: 'c-sci' }, c2), 'WATTSTOPPER');
  assert.equal(R.desiredFsrTemplateForJob({ jobType: 'Lutron', customer: 'c-sci' }, ctx), 'STANDARD');
  const c3 = R.withJobTypeProgramming(ctx, 'lutron', null);
  assert.equal(R.desiredFsrTemplateForJob({ jobType: 'Lutron', customer: 'c-sci' }, c3), null);
  assert.equal(ctx.programmingByTypeKey.get('lutron'), true);
});
test('summarizePlans counts actions and changes on finished jobs', () => {
  assert.deepEqual(R.summarizePlans([
    { action: 'create', jobStatus: 'COMPLETED' }, { action: 'reset', jobStatus: 'CONFIRMED' },
    { action: 'remove', jobStatus: 'BILLED' }, { action: 'keep_submitted', jobStatus: 'COMPLETED' },
    { action: 'none', jobStatus: 'PAID' },
  ]), { create: 1, reset: 1, remove: 1, keptSubmitted: 1, unchanged: 1, changedOnFinishedJobs: 2 });
});
test('nextLevitonLink keeps, clears or normalizes', () => {
  assert.equal(R.nextLevitonLink({ currentLink: 'https://a', templateKey: 'STANDARD' }), '');
  assert.equal(R.nextLevitonLink({ currentLink: 'https://a', templateKey: 'LEVITON_EXTERNAL' }), 'https://a');
  assert.equal(R.nextLevitonLink({ currentLink: 'x', templateKey: 'LEVITON_EXTERNAL', providedLink: 'leviton.com/f' }),
    'https://leviton.com/f');
});
test('fsrIdentity matches the web draft identity (resetAt as JSON gives it)', () => {
  const resetAt = new Date('2026-12-05T10:11:12.345Z');
  const doc = { _id: { toString: () => 'abc123' }, resetAt };
  const json = JSON.parse(JSON.stringify({ _id: 'abc123', resetAt }));
  assert.equal(R.fsrIdentity(doc), `${json._id}:${json.resetAt || ''}`);
  assert.equal(R.fsrIdentity(doc), 'abc123:2026-12-05T10:11:12.345Z');
  assert.equal(R.fsrIdentity({ _id: 'abc123', resetAt: null }), 'abc123:');
  assert.equal(R.fsrIdentity(null), '');
});
test('isStaleFsrSubmit: a changed form or identity is stale; old clients are not', () => {
  const doc = { _id: 'f1', templateKey: 'KORE', resetAt: new Date('2026-12-05T00:00:00.000Z') };
  const identity = 'f1:2026-12-05T00:00:00.000Z';
  assert.equal(R.isStaleFsrSubmit(doc, {}), false);
  assert.equal(R.isStaleFsrSubmit(doc), false);
  assert.equal(R.isStaleFsrSubmit(doc, { templateKey: null, fsrIdentity: null }), false);
  assert.equal(R.isStaleFsrSubmit(doc, { templateKey: 'KORE', fsrIdentity: identity }), false);
  assert.equal(R.isStaleFsrSubmit(doc, { templateKey: 'STANDARD', fsrIdentity: identity }), true);
  assert.equal(R.isStaleFsrSubmit(doc, { templateKey: 'KORE', fsrIdentity: 'f1:' }), true);
  assert.equal(R.isStaleFsrSubmit(doc, { fsrIdentity: 'f2:2026-12-05T00:00:00.000Z' }), true);
  assert.equal(R.isStaleFsrSubmit(doc, { templateKey: 'STANDARD' }), true);
});

// ── Past jobs: the assigned technician fills in the FSR; the job stays Completed ──
const past = { isPastJob: true, status: 'COMPLETED', assignedTechnician: 't1' };

test('techCanUnlockFsr: job in progress, or a past job in any status', () => {
  assert.equal(R.techCanUnlockFsr({ status: 'IN_PROGRESS' }), true);
  assert.equal(R.techCanUnlockFsr(past), true);
  assert.equal(R.techCanUnlockFsr({ ...past, status: 'BILLED' }), true);
  assert.equal(R.techCanUnlockFsr({ status: 'ASSIGNED' }), false);
  assert.equal(R.techCanUnlockFsr({ status: 'COMPLETED' }), false);
  assert.equal(R.techCanUnlockFsr(null), false);
});

test('techCanUnlockFsr: an Incomplete job that is Assigned or In Progress (stored, or end date passed)', () => {
  const at = new Date();
  assert.equal(R.techCanUnlockFsr({ status: 'ASSIGNED', incompleteAt: at }), true);
  assert.equal(R.techCanUnlockFsr({ status: 'ASSIGNED', endDate: '2026-12-10' }, '2026-12-11'), true);
  assert.equal(R.techCanUnlockFsr({ status: 'ASSIGNED', endDate: '2026-12-10' }, '2026-12-10'), false);
  assert.equal(R.techCanUnlockFsr({ status: 'CONFIRMED', incompleteAt: at }), false);
  assert.equal(R.techCanUnlockFsr({ status: 'BILLED', incompleteAt: at }), false);
});

test('pastJobFsrOpensToTech: a Completed past job with a technician', () => {
  assert.equal(R.pastJobFsrOpensToTech(past), true);
  assert.equal(R.pastJobFsrOpensToTech({ ...past, status: 'BILLED' }), false);
  assert.equal(R.pastJobFsrOpensToTech({ ...past, assignedTechnician: null }), false);
  assert.equal(R.pastJobFsrOpensToTech({ status: 'COMPLETED', assignedTechnician: 't1' }), false);
  assert.equal(R.pastJobFsrOpensToTech({ status: 'IN_PROGRESS', assignedTechnician: 't1' }), false);
  assert.equal(R.pastJobFsrOpensToTech(null), false);
});

test('fsrTechReminderApplies: job in progress, or a Completed past job; needs a technician', () => {
  assert.equal(R.fsrTechReminderApplies({ status: 'IN_PROGRESS', assignedTechnician: 't1' }), true);
  assert.equal(R.fsrTechReminderApplies(past), true);
  assert.equal(R.fsrTechReminderApplies({ ...past, status: 'BILLED' }), false);
  assert.equal(R.fsrTechReminderApplies({ status: 'COMPLETED', assignedTechnician: 't1' }), false);
  assert.equal(R.fsrTechReminderApplies({ status: 'IN_PROGRESS', assignedTechnician: null }), false);
  assert.equal(R.fsrTechReminderApplies(null), false);
});

test('fsrTechReminderApplies: a recorded Incomplete job still Assigned (not started)', () => {
  const at = new Date();
  assert.equal(R.fsrTechReminderApplies({ status: 'ASSIGNED', assignedTechnician: 't1', incompleteAt: at }), true);
  assert.equal(R.fsrTechReminderApplies({ status: 'ASSIGNED', assignedTechnician: 't1' }), false);
  assert.equal(R.fsrTechReminderApplies({ status: 'BILLED', assignedTechnician: 't1', incompleteAt: at }), false);
});

test('pastJobFsrOpenMessage names the job', () => {
  assert.equal(
    R.pastJobFsrOpenMessage({ title: 'Adult Day Care' }),
    'The FSR for past job "Adult Day Care" is open to you. Please fill it in and submit it.'
  );
});
