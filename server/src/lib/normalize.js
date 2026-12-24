// One spelling per phone, email, name and company, so the same person or company
// is recognised however it was typed.

export function phoneKey(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  const ten = digits.length > 10 ? digits.replace(/^(00)?(91|0)/, '') : digits;
  return /^[6-9]\d{9}$/.test(ten) ? ten : null;
}

export function emailKey(raw) {
  const email = String(raw || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null;
  let [local, domain] = email.split('@');
  local = local.split('+')[0];
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return local ? `${local}@${domain}` : null;
}

const words = (raw) => String(raw || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);

export const nameKey = (raw) => words(raw).sort().join(' ');

const COMPANY_NOISE = new Set(['pvt', 'private', 'ltd', 'limited', 'llp', 'inc', 'co', 'company', 'the', 'india']);
export function companyKey(raw) {
  const all = words(raw);
  const kept = all.filter((w) => !COMPANY_NOISE.has(w));
  return (kept.length ? kept : all).join(' ');
}

const FREE_MAIL = new Set(['gmail.com', 'yahoo.com', 'yahoo.co.in', 'outlook.com', 'hotmail.com', 'rediffmail.com', 'icloud.com']);
export function domainKey(raw) {
  const host = String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#:]/)[0];
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && !FREE_MAIL.has(host) ? host : null;
}

export const differByOneDigit = (a, b) => a.length === b.length && [...a].filter((ch, i) => ch !== b[i]).length === 1;

export const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
export const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;
export const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
