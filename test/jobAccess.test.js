const test = require('node:test');
const assert = require('node:assert/strict');
const { canDeleteJobDocument, fsrAttachmentsOf } = require('../src/utils/jobAccess');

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
