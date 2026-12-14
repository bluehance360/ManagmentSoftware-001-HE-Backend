const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The date (YYYY-MM-DD) in Los Angeles, where the jobs are: today when called without a value.
 * Not the server's own clock: the server runs in UTC, which is already tomorrow from 4–5 PM there.
 */
function toLocalDateOnly(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return laDateOnly(date);
}

function normalizeDateOnly(value) {
  if (!value) return null;

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (DATE_ONLY_RE.test(trimmed)) return trimmed;
  }

  return null;
}

function isDateOnly(value) {
  return DATE_ONLY_RE.test(String(value || ''));
}

/** YYYY-MM-DD → Date at local noon, so the calendar day doesn't shift across time zones. */
function dateOnlyToLocalNoon(dateOnly) {
  const normalized = normalizeDateOnly(dateOnly);
  if (!normalized) return null;
  const [year, month, day] = normalized.split('-').map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

/** Today's date (YYYY-MM-DD) in America/Los_Angeles, where the jobs are. The server itself runs in UTC. */
function laDateOnly(date = new Date()) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const parts = {};
  for (const p of dtf.formatToParts(date)) parts[p.type] = p.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function formatDateOnly(dateOnly, options = { month: 'short', day: 'numeric', year: 'numeric' }) {
  const normalized = normalizeDateOnly(dateOnly);
  if (!normalized) return '';
  const [year, month, day] = normalized.split('-').map(Number);
  const localDate = new Date(year, month - 1, day);
  return localDate.toLocaleDateString('en-US', options);
}

module.exports = {
  DATE_ONLY_RE,
  normalizeDateOnly,
  isDateOnly,
  toLocalDateOnly,
  dateOnlyToLocalNoon,
  laDateOnly,
  formatDateOnly,
};
