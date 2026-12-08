// Pure query pieces for GET /api/jobs: sort, skip and the scheduled-date range.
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

/** Calendar month: jobs scheduled from `from` to `to`, both inclusive. Anything not a YYYY-MM-DD date is ignored. */
function scheduledDateRange(from, to) {
  const range = {};
  if (typeof from === 'string' && DATE_ONLY_RE.test(from)) range.$gte = from;
  if (typeof to === 'string' && DATE_ONLY_RE.test(to)) range.$lte = to;
  return Object.keys(range).length ? { scheduledDate: range } : {};
}

module.exports = { jobListSort, jobListSkip, scheduledDateRange };
