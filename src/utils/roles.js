/**
 * A user can hold several roles (e.g. Admin + Technician).
 *
 * - `roles` lists every role the user holds.
 * - `role` is the highest of them (Admin > Office Manager > Technician). It decides what
 *   the user can see and do, exactly as before multiple roles existed.
 * - "Is this person a technician?" (assignable to jobs, certifications, time off, calendar
 *   colour) is answered from `roles`, so an Admin + Technician is both.
 */
const { ROLES } = require('../config/constants');

/** Highest first. */
const ROLE_ORDER = [ROLES.ADMIN, ROLES.OFFICE_MANAGER, ROLES.TECHNICIAN];

const ROLE_LABELS = {
  [ROLES.ADMIN]: 'Administrator',
  [ROLES.OFFICE_MANAGER]: 'Office Manager',
  [ROLES.TECHNICIAN]: 'Technician',
};

/** Known roles only, no duplicates, highest first. */
function normalizeRoles(list) {
  const given = new Set((Array.isArray(list) ? list : [list]).filter(Boolean));
  return ROLE_ORDER.filter((role) => given.has(role));
}

/** The role that drives permissions: the highest one held. */
function primaryRole(list) {
  return normalizeRoles(list)[0] || null;
}

/** Every role a user (or invitation) holds; older records without `roles` fall back to `role`. */
function userRoles(user) {
  if (!user) return [];
  const list = normalizeRoles(user.roles);
  return list.length ? list : normalizeRoles(user.role);
}

function hasRole(user, role) {
  return userRoles(user).includes(role);
}

function isTechnician(user) {
  return hasRole(user, ROLES.TECHNICIAN);
}

function roleLabel(role) {
  return ROLE_LABELS[role] || role || 'User';
}

/** "Administrator & Technician" */
function rolesLabel(list) {
  return normalizeRoles(list).map(roleLabel).join(' & ');
}

/** Mongo filter for users holding a role. */
function withRole(role) {
  return { roles: role };
}

/**
 * Fill `roles` from `role` on records saved before multiple roles existed. Idempotent;
 * run once the database is connected.
 */
async function backfillRoles(Model) {
  return Model.updateMany(
    { $or: [{ roles: { $exists: false } }, { roles: { $size: 0 } }], role: { $type: 'string' } },
    [{ $set: { roles: ['$role'] } }]
  );
}

module.exports = {
  ROLE_ORDER,
  ROLE_LABELS,
  normalizeRoles,
  primaryRole,
  userRoles,
  hasRole,
  isTechnician,
  roleLabel,
  rolesLabel,
  withRole,
  backfillRoles,
};
