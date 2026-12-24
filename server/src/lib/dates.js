// Business dates are Indian calendar days, held as midnight UTC of that day.
const DAY = 86_400_000;

export const today = () => new Date(Math.floor((Date.now() + 330 * 60_000) / DAY) * DAY);
export const addDays = (date, n) => new Date(date.getTime() + n * DAY);
export const ymd = (date) => date.toISOString().slice(0, 10);

export function parseDay(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(text || ''))) return null;
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && ymd(d) === text ? d : null;
}
export const later = (a, b) => (a > b ? a : b);

// Completed years between two business dates, plus one: the first year is 1.
export function yearNumber(start, date) {
  const years = date.getUTCFullYear() - start.getUTCFullYear();
  const before = date.getUTCMonth() < start.getUTCMonth() || (date.getUTCMonth() === start.getUTCMonth() && date.getUTCDate() < start.getUTCDate());
  return Math.max(1, years - (before ? 1 : 0) + 1);
}
export const dayOfMonth = (date, d, addMonths = 0) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + addMonths, d));
export const addMonths = (date, n) => dayOfMonth(date, date.getUTCDate(), n);
export const quarterStart = (date, back = 0) => new Date(Date.UTC(date.getUTCFullYear(), Math.floor(date.getUTCMonth() / 3) * 3 - back * 3, 1));

// Monday to Saturday. Public holidays are not known here, so the date shown is never later than the promise.
export function addWorkingDays(date, n) {
  let d = date;
  for (let left = n; left > 0;) {
    d = addDays(d, 1);
    if (d.getUTCDay() !== 0) left -= 1;
  }
  return d;
}
// The Indian calendar day of a moment.
export const dayOf = (moment) => new Date(Math.floor((moment.getTime() + 330 * 60_000) / DAY) * DAY);
