// Time-based one-time codes (RFC 6238): SHA-1, 30-second steps, 6 digits.
import crypto from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newSecret() {
  return Array.from(crypto.randomBytes(32), (b) => B32[b % 32]).join('');
}

function decode(secret) {
  let bits = '';
  for (const ch of secret) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  return Buffer.from((bits.match(/.{8}/g) || []).map((b) => parseInt(b, 2)));
}

export const stepNow = (ms = Date.now()) => Math.floor(ms / 30_000);

export function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', decode(secret)).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// Returns the matching step, or null. One step either side allows for clock drift;
// a step at or before `lastStep` is refused, so a code works once.
export function matchCode(secret, code, lastStep) {
  if (!/^\d{6}$/.test(String(code || ''))) return null;
  const now = stepNow();
  for (const step of [now, now - 1, now + 1]) {
    if (lastStep != null && step <= lastStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(String(code)))) return step;
  }
  return null;
}
