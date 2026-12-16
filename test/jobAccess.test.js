const test = require('node:test');
const assert = require('node:assert/strict');
const {
  canDeleteJobDocument,
  fsrAttachmentsOf,
  withoutOfficeOnlyDocuments,
  uploadedDocumentFlags,
  siteInfoMarkError,
} = require('../src/utils/jobAccess');

const admin = { _id: 'a1', role: 'ADMIN' };
const manager = { _id: 'm1', role: 'OFFICE_MANAGER' };
const tech = { _id: 't1', role: 'TECHNICIAN' };
const otherTech = { _id: 't2', role: 'TECHNICIAN' };

test('canDeleteJobDocument: whoever uploaded a document can delete it', () => {
  assert.equal(canDeleteJobDocument(tech, { uploadedBy: 't1' }), true);
  assert.equal(canDeleteJobDocument(admin, { uploadedBy: { _id: 'a1' } }), true);
});

test("canDeleteJobDocument: other people's job documents stay (as before)", () => {
  assert.equal(canDeleteJobDocument(admin, { uploadedBy: 't1' }), false);
  assert.equal(canDeleteJobDocument(otherTech, { uploadedBy: 't1' }), false);
  assert.equal(canDeleteJobDocument(admin, {}), false);
});

test("canDeleteJobDocument: the office can delete any file attached to an FSR, technicians can't", () => {
  const attachment = { uploadedBy: 't1', fsrJob: 'job1' };
  assert.equal(canDeleteJobDocument(admin, attachment), true);
  assert.equal(canDeleteJobDocument(manager, attachment), true);
  assert.equal(canDeleteJobDocument(otherTech, attachment), false);
});

test('canDeleteJobDocument: a technician cannot delete an FSR attachment even one they uploaded', () => {
  assert.equal(canDeleteJobDocument(tech, { uploadedBy: 't1', fsrJob: 'job1' }), false);
});

test("fsrAttachmentsOf: only files attached to this job's FSR, newest first, without storage keys", () => {
  const docs = [
    { _id: 'd1', key: 'k1', fileName: 'plan.pdf', uploadedAt: new Date('2026-12-01') },
    { _id: 'd2', key: 'k2', fileName: 'old.lmc', fsrJob: 'job1', note: 'LMCS', uploadedBy: { _id: 't1', name: 'Tech', role: 'TECHNICIAN' }, uploadedAt: new Date('2026-12-02') },
    { _id: 'd3', key: 'k3', fileName: 'other-visit.lmc', fsrJob: 'job2', uploadedAt: new Date('2026-12-03') },
    { _id: 'd4', key: 'k4', fileName: 'new.lmc', fsrJob: { toString: () => 'job1' }, uploadedAt: new Date('2026-12-04') },
  ];
  const result = fsrAttachmentsOf(docs, 'job1');
  assert.deepEqual(result.map((d) => d._id), ['d4', 'd2']);
  assert.equal(result[1].note, 'LMCS');
  assert.equal(result[1].uploadedBy.name, 'Tech');
  assert.equal(result[1].key, undefined);
});

test('fsrAttachmentsOf: no documents → empty list', () => {
  assert.deepEqual(fsrAttachmentsOf(undefined, 'job1'), []);
});

test('withoutOfficeOnlyDocuments: drops office-only documents from every job in a response', () => {
  const body = {
    success: true,
    data: {
      _id: 'job1',
      documents: [{ _id: 'd1' }, { _id: 'po', officeOnly: true }],
      linkedLead: { documents: [{ _id: 'd2', officeOnly: true }, { _id: 'd3', officeOnly: false }] },
      returnVisitJobs: [{ _id: 'job2', documents: [{ _id: 'po2', officeOnly: true }] }],
    },
  };
  const result = withoutOfficeOnlyDocuments(body);
  assert.deepEqual(result.data.documents.map((d) => d._id), ['d1']);
  assert.deepEqual(result.data.linkedLead.documents.map((d) => d._id), ['d3']);
  assert.deepEqual(result.data.returnVisitJobs[0].documents, []);
  assert.equal(result.success, true);
});

test('withoutOfficeOnlyDocuments: works on Mongoose documents (anything with toJSON)', () => {
  const job = { toJSON: () => ({ _id: 'job1', documents: [{ _id: 'po', officeOnly: true }, { _id: 'd1' }] }) };
  const result = withoutOfficeOnlyDocuments({ data: [job] });
  assert.deepEqual(result.data[0].documents.map((d) => d._id), ['d1']);
});

test('withoutOfficeOnlyDocuments: leaves other bodies alone', () => {
  assert.equal(withoutOfficeOnlyDocuments(undefined), undefined);
  assert.equal(withoutOfficeOnlyDocuments(null), null);
  assert.deepEqual(withoutOfficeOnlyDocuments({ success: false, error: 'x' }), { success: false, error: 'x' });
});

test('uploadedDocumentFlags: the office can file a document as office only, which is never site info', () => {
  assert.deepEqual(uploadedDocumentFlags({ officeOnly: true, isSiteInfo: true }, admin), { isFsrAttachment: false, officeOnly: true, isSiteInfo: false });
  assert.deepEqual(uploadedDocumentFlags({ officeOnly: true }, manager), { isFsrAttachment: false, officeOnly: true, isSiteInfo: false });
});

test("uploadedDocumentFlags: a technician's upload is never office only", () => {
  assert.deepEqual(uploadedDocumentFlags({ officeOnly: true }, tech), { isFsrAttachment: false, officeOnly: false, isSiteInfo: false });
});

test('uploadedDocumentFlags: an FSR attachment is neither office only nor site info', () => {
  assert.deepEqual(uploadedDocumentFlags({ isFsrAttachment: true, officeOnly: true, isSiteInfo: true }, admin), { isFsrAttachment: true, officeOnly: false, isSiteInfo: false });
});

test('uploadedDocumentFlags: a plain document keeps its site-info choice', () => {
  assert.deepEqual(uploadedDocumentFlags({ isSiteInfo: true }, admin), { isFsrAttachment: false, officeOnly: false, isSiteInfo: true });
  assert.deepEqual(uploadedDocumentFlags({}, tech), { isFsrAttachment: false, officeOnly: false, isSiteInfo: false });
});

test('siteInfoMarkError: a file can be marked as site info only on a job set to "Attach site info PDF"', () => {
  const doc = { _id: 'd1' };
  assert.equal(siteInfoMarkError({ siteInfoMode: 'PDF' }, doc, true), null);
  assert.equal(
    siteInfoMarkError({ siteInfoMode: 'TEXT' }, doc, true),
    'This job uses typed site info. Turn on "Attach site info PDF" in Edit job first.'
  );
  assert.equal(
    siteInfoMarkError({}, doc, true),
    'This job uses typed site info. Turn on "Attach site info PDF" in Edit job first.',
    'no mode = typed text (the default)'
  );
});

test('siteInfoMarkError: unmarking is always allowed', () => {
  assert.equal(siteInfoMarkError({ siteInfoMode: 'TEXT' }, { _id: 'd1' }, false), null);
  assert.equal(siteInfoMarkError({ siteInfoMode: 'TEXT' }, { officeOnly: true }, false), null);
});

test("siteInfoMarkError: office-only and FSR files can't be site info", () => {
  assert.equal(siteInfoMarkError({ siteInfoMode: 'PDF' }, { officeOnly: true }, true), "An office-only document can't be site info");
  assert.equal(siteInfoMarkError({ siteInfoMode: 'PDF' }, { fsrJob: 'j1' }, true), "A file attached to the FSR can't be site info");
});

test('canAddReceipt: technicians on their own jobs; Admin + Technician only on jobs assigned to them', () => {
  const { canAddReceipt } = require('../src/utils/jobAccess');
  const brian = { _id: 'b1', role: 'ADMIN', roles: ['ADMIN', 'TECHNICIAN'] };
  const job = (fields) => ({ status: 'IN_PROGRESS', ...fields });

  assert.equal(canAddReceipt(tech, job({ assignedTechnician: 't1' })), true);
  assert.equal(canAddReceipt(tech, job({ secondaryAssignedTechnician: { _id: 't1' } })), true);
  assert.equal(canAddReceipt(tech, job({ assignedTechnician: 't2' })), false);

  assert.equal(canAddReceipt(brian, job({ assignedTechnician: 'b1' })), true);
  assert.equal(canAddReceipt(brian, job({ secondaryAssignedTechnician: 'b1' })), true);
  assert.equal(canAddReceipt(brian, job({ assignedTechnician: 't1' })), false);
  assert.equal(
    canAddReceipt(brian, job({ status: 'CONFIRMED', jobVisitKind: 'RETURN', parentJob: { assignedTechnician: 'b1' } })),
    true
  );

  assert.equal(canAddReceipt(admin, job({ assignedTechnician: 'a1' })), false);
  assert.equal(canAddReceipt(manager, job({ assignedTechnician: 'm1' })), false);
});
