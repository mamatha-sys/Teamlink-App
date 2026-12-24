import crypto from 'node:crypto';
import { config } from '../config.js';

const derive = (label) => Buffer.from(crypto.hkdfSync('sha256', config.dataKey, Buffer.alloc(0), label, 32));
const encKey = derive('teamlink-referral/encrypt/v1');
const hashKey = derive('teamlink-referral/lookup-hash/v1');

export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey, iv);
  const body = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}

export function decrypt(stored) {
  const raw = Buffer.from(stored.slice(3), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', encKey, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

// For finding equal values (PAN, bank account) without being able to read them.
// The kind keeps a PAN and an account number from ever sharing a hash.
export const lookupHash = (kind, value) => crypto.createHmac('sha256', hashKey).update(`${kind}:${value}`).digest('hex');
export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function tempPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 14 }, () => letters[crypto.randomInt(letters.length)]).join('');
}

export function referralCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 8 }, () => chars[crypto.randomInt(chars.length)]).join('');
}
