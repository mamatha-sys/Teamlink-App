// Opens in Excel. A text cell that starts like a formula gets a leading quote,
// so a name typed as "=HYPERLINK(...)" stays text.
const cell = (v) => {
  if (v == null) return '';
  if (typeof v === 'number') return String(v);
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(rows) {
  if (!rows.length) return '\uFEFFNo rows\r\n';
  const heads = Object.keys(rows[0]);
  return `\uFEFF${[heads, ...rows.map((r) => heads.map((h) => r[h]))].map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`;
}
