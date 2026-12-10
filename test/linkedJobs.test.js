const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/utils/linkedJobs');

const lead = {
  _id: 'lead',
  title: 'Adult Day Care',
  status: 'ASSIGNED',
  scheduledDate: '2026-12-10',
  assignedTechnician: 'tech-1',
  secondaryAssignedTechnician: 'tech-2',
  assignmentChecklist: { firstPageReceived: true, printsDrawingsReceived: false, siteContactInfoReceived: true },
};
const follower = (over = {}) => ({ _id: 'f', status: 'CONFIRMED', followsJob: 'lead', followReleasedAt: null, ...over });

test('title 24 type key and follower title', () => {
  assert.equal(L.TITLE24_TYPE_KEY, 'title 24');
  assert.equal(L.followerTitleFor('Adult Day Care'), 'Adult Day Care – Title 24');
});

test('followerTitleFor: a name typed for the Title 24 job wins; blank keeps the default', () => {
  assert.equal(L.followerTitleFor('Adult Day Care', 'ADC Lighting Acceptance'), 'ADC Lighting Acceptance');
  assert.equal(L.followerTitleFor('Adult Day Care', '  ADC Acceptance  '), 'ADC Acceptance');
  assert.equal(L.followerTitleFor('Adult Day Care', '   '), 'Adult Day Care – Title 24');
  assert.equal(L.followerTitleFor('Adult Day Care', undefined), 'Adult Day Care – Title 24');
});

test('isWaiting: linked and not released', () => {
  assert.equal(L.isWaiting(follower()), true);
  assert.equal(L.isWaiting(follower({ followReleasedAt: new Date() })), false);
  assert.equal(L.isWaiting(follower({ followsJob: null })), false);
  assert.equal(L.isWaiting({ _id: 'x' }), false);
  assert.equal(L.isWaiting(null), false);
});

test('isNotStarted: tentative, confirmed or assigned', () => {
  for (const status of ['TENTATIVE', 'CONFIRMED', 'ASSIGNED']) assert.equal(L.isNotStarted({ status }), true);
  for (const status of ['IN_PROGRESS', 'COMPLETED', 'BILLED', 'PAID', 'CLOSED']) assert.equal(L.isNotStarted({ status }), false);
});

test('leadIdOf: a return visit points at its original job; any other job at itself', () => {
  assert.equal(L.leadIdOf({ _id: 'j1', jobVisitKind: 'STANDARD', parentJob: null }), 'j1');
  assert.equal(L.leadIdOf({ _id: 'r1', jobVisitKind: 'RETURN', parentJob: 'j1' }), 'j1');
  assert.equal(L.leadIdOf({ _id: 'r1', jobVisitKind: 'RETURN', parentJob: { _id: 'j1', title: 'x' } }), 'j1');
  assert.equal(L.leadIdOf({ _id: 'j2' }), 'j2');
});

test('followerSyncPlan confirm: only a tentative follower is confirmed', () => {
  assert.deepEqual(L.followerSyncPlan('confirm', follower({ status: 'TENTATIVE' }), lead), { status: 'CONFIRMED' });
  assert.equal(L.followerSyncPlan('confirm', follower({ status: 'CONFIRMED' }), lead), null);
});

test('followerSyncPlan assign/reassign: same techs, checklist, ASSIGNED', () => {
  const expected = {
    status: 'ASSIGNED',
    assignedTechnician: 'tech-1',
    secondaryAssignedTechnician: 'tech-2',
    assignmentChecklist: lead.assignmentChecklist,
  };
  assert.deepEqual(L.followerSyncPlan('assign', follower({ status: 'CONFIRMED' }), lead), expected);
  // Reassign only changes the techs: a return visit's default (all-false) checklist must not wipe the copied one.
  const { assignmentChecklist, ...reassignExpected } = expected;
  assert.deepEqual(L.followerSyncPlan('reassign', follower({ status: 'ASSIGNED' }), lead), reassignExpected);
  // No secondary on the lead → follower's secondary cleared, not left behind.
  assert.equal(
    L.followerSyncPlan('assign', follower(), { ...lead, secondaryAssignedTechnician: undefined }).secondaryAssignedTechnician,
    null
  );
});

test('followerSyncPlan reverts mirror one step back', () => {
  assert.deepEqual(L.followerSyncPlan('revertToConfirmed', follower({ status: 'ASSIGNED' }), lead), {
    status: 'CONFIRMED',
    assignedTechnician: null,
    secondaryAssignedTechnician: null,
  });
  assert.equal(L.followerSyncPlan('revertToConfirmed', follower({ status: 'CONFIRMED' }), lead), null);
  assert.deepEqual(L.followerSyncPlan('revertToTentative', follower({ status: 'CONFIRMED' }), lead), { status: 'TENTATIVE' });
  assert.equal(L.followerSyncPlan('revertToTentative', follower({ status: 'ASSIGNED' }), lead), null);
});

test('followerSyncPlan date: takes the source job date', () => {
  assert.deepEqual(L.followerSyncPlan('date', follower(), { scheduledDate: '2026-12-12' }), { scheduledDate: '2026-12-12' });
});

test('followerSyncPlan date: keeps its own end date unless the new date passes it', () => {
  assert.deepEqual(
    L.followerSyncPlan('date', follower({ endDate: '2026-12-14' }), { scheduledDate: '2026-12-12' }),
    { scheduledDate: '2026-12-12' }
  );
  assert.deepEqual(
    L.followerSyncPlan('date', follower({ endDate: '2026-12-12' }), { scheduledDate: '2026-12-12' }),
    { scheduledDate: '2026-12-12' }
  );
  assert.deepEqual(
    L.followerSyncPlan('date', follower({ endDate: '2026-12-11' }), { scheduledDate: '2026-12-12' }),
    { scheduledDate: '2026-12-12', endDate: null }
  );
});

test('followerSyncPlan: a started, released or unlinked follower is never changed', () => {
  assert.equal(L.followerSyncPlan('reassign', follower({ status: 'IN_PROGRESS' }), lead), null);
  assert.equal(L.followerSyncPlan('date', follower({ status: 'COMPLETED' }), lead), null);
  assert.equal(L.followerSyncPlan('assign', follower({ followReleasedAt: new Date() }), lead), null);
  assert.equal(L.followerSyncPlan('assign', follower({ followsJob: null }), lead), null);
  assert.equal(L.followerSyncPlan('assign', null, lead), null);
});

test('followerSyncPlan: unknown change → error, not a silent no-op', () => {
  assert.throws(() => L.followerSyncPlan('bogus', follower(), lead), /Unknown linked-job change/);
});

test('overdueClockStart: waiting → no clock; released → later of assignment and release; normal → assignment', () => {
  const assignedAt = new Date('2026-12-10T10:00:00Z');
  const releasedLater = new Date('2026-12-11T15:00:00Z');
  const releasedEarlier = new Date('2026-12-09T15:00:00Z');
  assert.equal(L.overdueClockStart(follower(), assignedAt), null);
  assert.equal(L.overdueClockStart(follower({ followReleasedAt: releasedLater }), assignedAt).toISOString(), releasedLater.toISOString());
  assert.equal(L.overdueClockStart(follower({ followReleasedAt: releasedEarlier }), assignedAt).toISOString(), assignedAt.toISOString());
  assert.equal(L.overdueClockStart({ _id: 'plain' }, assignedAt), assignedAt);
});

test('releasesOnSignatureLink: only a job in progress (the tech is in Mark Completed)', () => {
  assert.equal(L.releasesOnSignatureLink({ status: 'IN_PROGRESS' }), true);
  for (const status of ['TENTATIVE', 'CONFIRMED', 'ASSIGNED', 'COMPLETED']) {
    assert.equal(L.releasesOnSignatureLink({ status }), false);
  }
  assert.equal(L.releasesOnSignatureLink(null), false);
});

test('leadSiteInfo: the programming job\'s site info, only for someone who can see that job', () => {
  const populated = {
    _id: 'lead',
    title: 'Adult Day Care',
    siteInfoMode: 'PDF',
    siteInfoText: '',
    documents: [
      { _id: 'd1', fileName: 'site.pdf', isSiteInfo: true },
      { _id: 'd2', fileName: 'quote.pdf', isSiteInfo: false },
    ],
  };
  assert.deepEqual(L.leadSiteInfo(populated, true), {
    jobId: 'lead',
    siteInfoMode: 'PDF',
    siteInfoText: '',
    documents: [{ _id: 'd1', fileName: 'site.pdf', isSiteInfo: true }],
  });
  assert.equal(L.leadSiteInfo(populated, false), null);
  assert.equal(L.leadSiteInfo('lead', true), null); // not populated
  assert.equal(L.leadSiteInfo(null, true), null);
  assert.deepEqual(L.leadSiteInfo({ _id: 'lead', title: 'x', siteInfoText: 'Gate code 12' }, true), {
    jobId: 'lead',
    siteInfoMode: 'TEXT',
    siteInfoText: 'Gate code 12',
    documents: [],
  });
});

test('followerAssignRefusal: certification first, then availability on the Title 24 date', () => {
  const base = { followerTitle: 'Adult Day Care – Title 24', techName: 'Sam' };
  assert.equal(L.followerAssignRefusal(base), null);
  assert.equal(
    L.followerAssignRefusal({ ...base, certError: 'Technician Sam is not certified for Title 24' }),
    'Sam isn\'t certified for Title 24, which the linked job "Adult Day Care – Title 24" needs.'
  );
  assert.equal(
    L.followerAssignRefusal({ ...base, unavailableReason: 'Approved time off' }),
    'Sam is unavailable on the date of the linked job "Adult Day Care – Title 24": Approved time off'
  );
  assert.equal(
    L.followerAssignRefusal({ ...base, certError: 'x', unavailableReason: 'y' }),
    'Sam isn\'t certified for Title 24, which the linked job "Adult Day Care – Title 24" needs.'
  );
  assert.equal(
    L.followerAssignRefusal({ followerTitle: 'T', unavailableReason: 'Off' }),
    'This technician is unavailable on the date of the linked job "T": Off'
  );
});

test('linkedDeleteRefusal: deleting both is refused when the Title 24 job is billed', () => {
  assert.equal(L.linkedDeleteRefusal(null), null);
  for (const status of ['TENTATIVE', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'PAID', 'CLOSED']) {
    assert.equal(L.linkedDeleteRefusal({ title: 'ADC – Title 24', status }), null);
  }
  assert.equal(
    L.linkedDeleteRefusal({ title: 'ADC – Title 24', status: 'BILLED' }),
    'Title 24 job "ADC – Title 24" is billed and can\'t be deleted. Delete only this job, or cancel.'
  );  // From the Title 24 job's side, the linked job is its programming job.
  assert.equal(
    L.linkedDeleteRefusal({ title: 'Adult Day Care', status: 'BILLED' }, 'programming job'),
    'Programming job "Adult Day Care" is billed and can\'t be deleted. Delete only this job, or cancel.'
  );
  assert.equal(L.linkedDeleteRefusal({ title: 'Adult Day Care', status: 'ASSIGNED' }, 'programming job'), null);
});
