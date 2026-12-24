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
