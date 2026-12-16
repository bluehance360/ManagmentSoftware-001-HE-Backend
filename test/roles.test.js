const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeRoles,
  primaryRole,
  userRoles,
  hasRole,
  isTechnician,
  rolesLabel,
} = require('../src/utils/roles');

test('normalizeRoles: known roles only, no duplicates, highest first', () => {
  assert.deepEqual(normalizeRoles(['TECHNICIAN', 'ADMIN', 'TECHNICIAN', 'BOSS']), ['ADMIN', 'TECHNICIAN']);
  assert.deepEqual(normalizeRoles('OFFICE_MANAGER'), ['OFFICE_MANAGER']);
  assert.deepEqual(normalizeRoles(undefined), []);
});

test('primaryRole: the highest role held', () => {
  assert.equal(primaryRole(['TECHNICIAN', 'OFFICE_MANAGER']), 'OFFICE_MANAGER');
  assert.equal(primaryRole(['TECHNICIAN', 'ADMIN']), 'ADMIN');
  assert.equal(primaryRole([]), null);
});

test('userRoles: roles when set, else the single legacy role', () => {
  assert.deepEqual(userRoles({ role: 'ADMIN', roles: ['ADMIN', 'TECHNICIAN'] }), ['ADMIN', 'TECHNICIAN']);
  assert.deepEqual(userRoles({ role: 'TECHNICIAN' }), ['TECHNICIAN']);
  assert.deepEqual(userRoles({ role: 'TECHNICIAN', roles: [] }), ['TECHNICIAN']);
  assert.deepEqual(userRoles(null), []);
});

test('hasRole / isTechnician: an Admin + Technician is a technician', () => {
  const brian = { role: 'ADMIN', roles: ['ADMIN', 'TECHNICIAN'] };
  assert.equal(isTechnician(brian), true);
  assert.equal(hasRole(brian, 'ADMIN'), true);
  assert.equal(hasRole(brian, 'OFFICE_MANAGER'), false);
  assert.equal(isTechnician({ role: 'ADMIN' }), false);
  assert.equal(isTechnician({ role: 'TECHNICIAN' }), true);
});

test('rolesLabel', () => {
  assert.equal(rolesLabel(['TECHNICIAN', 'ADMIN']), 'Administrator & Technician');
  assert.equal(rolesLabel(['OFFICE_MANAGER']), 'Office Manager');
});
