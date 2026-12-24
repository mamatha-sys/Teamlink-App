import { z } from 'zod';
import { AppError } from './errors.js';
import { emailKey, GSTIN, IFSC, PAN, phoneKey } from './normalize.js';
import { parseDay } from './dates.js';
import { MAX_PAISE } from './money.js';

// The database cannot store these, so they are refused here instead of failing there.
const unreadable = (v) => typeof v === 'string' && (v.includes('\0') || !v.isWellFormed());

export function parse(schema, input) {
  if (Object.values(input ?? {}).flat().some(unreadable)) throw new AppError(400, 'The text has a character that cannot be saved. Type it again.');
  const r = schema.safeParse(input ?? {});
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  throw new AppError(400, issue.message, { field: issue.path.join('.') || undefined });
}

const clean = (v) => (typeof v === 'string' ? v.trim().replace(/[ \t]+/g, ' ') : v);
const blank = (v) => (v === '' || v === null ? undefined : v);

export const text = (label, max = 120, min = 1) => z.preprocess(clean, z.string({ error: `Enter ${label}.` }).min(min, `Enter ${label}.`).max(max, `${label} is too long.`));
export const optText = (max = 500) => z.preprocess((v) => blank(clean(v)), z.string().max(max, 'That text is too long.').optional());
export const phone = z.preprocess(clean, z.string({ error: 'Enter a 10-digit mobile number.' }).max(20).refine((v) => phoneKey(v), 'Enter a 10-digit mobile number.'));
export const email = z.preprocess(clean, z.string({ error: 'Enter an email address.' }).max(160).refine((v) => emailKey(v), 'Enter a correct email address.').transform((v) => v.toLowerCase()));
export const optEmail = z.preprocess((v) => blank(clean(v)), email.optional());

const upper = (v) => (typeof v === 'string' ? v.replace(/\s+/g, '').toUpperCase() : v);
export const pan = z.preprocess(upper, z.string({ error: 'Enter the PAN.' }).regex(PAN, 'Enter a correct PAN, like ABCDE1234F.'));
export const optPan = z.preprocess((v) => blank(upper(v)), z.string().regex(PAN, 'Enter a correct PAN, like ABCDE1234F.').optional());
export const optGstin = z.preprocess((v) => blank(upper(v)), z.string().regex(GSTIN, 'Enter a correct 15-character GSTIN.').optional());
export const ifsc = z.preprocess(upper, z.string({ error: 'Enter the IFSC.' }).regex(IFSC, 'Enter a correct IFSC, like HDFC0001234.'));
export const account = z.preprocess(upper, z.string({ error: 'Enter the account number.' }).regex(/^\d{9,18}$/, 'Enter a correct account number (9 to 18 digits).'));

export const day = (label) => z.preprocess(clean, z.string({ error: `Pick ${label}.` }).refine((v) => parseDay(v), `Pick ${label}.`).transform(parseDay));

// People type rupees; the system keeps paise.
export const money = (label) => z.preprocess(
  (v) => (typeof v === 'string' ? Number(v.replace(/[,\s₹]/g, '') || NaN) : v),
  z.number({ error: `Enter ${label} in rupees.` }).positive(`Enter ${label} in rupees.`)
    .transform((v) => Math.round(v * 100)).refine((v) => v > 0, `Enter ${label} in rupees.`).refine((v) => v <= MAX_PAISE, `${label} is above the ₹2 crore limit.`),
);
export const optMoney = (label) => z.preprocess(blank, money(label).optional());
export const percent = (label, min = 0.01, max = 100) => z.preprocess((v) => (typeof v === 'string' ? Number(v.replace('%', '').trim() || NaN) : v), z.number({ error: `Enter ${label}.` }).min(min, `Enter ${label}.`).max(max, `${label} cannot be above ${max}%.`)).transform((v) => Math.round(v * 100));
export const count = (label, min, max) => z.preprocess((v) => (typeof v === 'string' ? Number(v.trim() || NaN) : v), z.number({ error: `Enter ${label}.` }).int(`Enter ${label}.`).min(min, `Enter ${label}.`).max(max, `${label} is too high.`));
export const optDay = z.preprocess(blank, z.string().refine((v) => parseDay(v), 'Pick a date.').transform(parseDay).optional());
export const yes = (message) => z.preprocess((v) => v === true || v === 'true' || v === 'on', z.literal(true, { error: message }));
export const bool = z.preprocess((v) => v === true || v === 'true' || v === 'on', z.boolean());
export const id = z.string().min(1).max(60);

export const password = z.string({ error: 'Choose a password.' }).min(12, 'Use at least 12 characters.').max(72, 'Use at most 72 characters.')
  .refine((p) => /\p{L}/u.test(p) && /\d/.test(p), 'Use letters and at least one number.');
export { z };
