// Pure query pieces for GET /api/jobs: sort, skip and the calendar date range.
const { DATE_ONLY_RE } = require('./dateOnly');

/** Jobs page: by scheduled date (dates are YYYY-MM-DD text, so text order is date order). Others: newest created. */
function jobListSort(sort) {
  if (sort === 'scheduled_desc') return { scheduledDate: -1, _id: -1 };
  if (sort === 'scheduled_asc') return { scheduledDate: 1, _id: 1 };
  return { createdAt: -1 };
}

/** Rows to skip: the jobs page asks for its next batch by offset; other callers use page numbers. */
function jobListSkip({ page, limit, offset }) {
  if (offset !== undefined && /^\d+$/.test(String(offset))) return Number(offset);
  return (Math.max(parseInt(page, 10) || 1, 1) - 1) * (parseInt(limit, 10) || 0);
}

function isDateOnly(value) {
  return typeof value === 'string' && DATE_ONLY_RE.test(value);
}

/**
 * Calendar month: the jobs on the calendar between `from` and `to` (both inclusive). A job is on
 * every day from its scheduled date to its end date (or only its scheduled date), so one that
 * started before `from` still counts when it runs into the range. Anything not a YYYY-MM-DD date is
 * ignored. Added under `$and`, so it never replaces another `$or` on the filter.
 */
function withCalendarRange(filter, from, to) {
  const clauses = [];
  if (isDateOnly(to)) clauses.push({ scheduledDate: { $lte: to } });
  if (isDateOnly(from)) clauses.push({ $or: [{ scheduledDate: { $gte: from } }, { endDate: { $gte: from } }] });
  return clauses.length ? { ...filter, $and: [...(filter.$and || []), ...clauses] } : filter;
}

/** "My jobs": only jobs where `userId` is the primary or secondary technician. */
function withAssignedToUser(filter, userId) {
  const mine = { $or: [{ assignedTechnician: userId }, { secondaryAssignedTechnician: userId }] };
  return { ...filter, $and: [...(filter.$and || []), mine] };
}

module.exports = { jobListSort, jobListSkip, withCalendarRange, withAssignedToUser };
