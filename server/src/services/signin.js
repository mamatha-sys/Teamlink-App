// Counting wrong passwords and codes. The answer is judged inside change(), where the lock is
// read again, so a burst of guesses at the same moment gets no more tries than a slow one.
import bcrypt from 'bcryptjs';
import { policy } from '../config.js';
import { change } from '../db.js';
import { audit } from '../lib/audit.js';
import { AppError, bad } from '../lib/errors.js';

const locked = (user) => user.lockedUntil > new Date();
const lockedError = () => new AppError(423, `Too many wrong tries. This login is locked for up to ${policy.lockMinutes} minutes.`);
const refuseIfLocked = (user) => { if (locked(user)) throw lockedError(); };

// check(user) returns null when the guess is wrong. onRight runs in the same transaction.
export const judge = (user, req, check, onRight) => change(async (tx) => {
  const now = await tx.user.findUnique({ where: { id: user.id } });
  if (locked(now)) return { locked: true };
  const value = check(now);
  if (value != null) {
    await onRight?.(tx, value);
    return { right: true };
  }
  const tries = now.failedLogins + 1;
  const lock = tries >= policy.maxFailedLogins;
  await tx.user.update({ where: { id: user.id }, data: lock ? { failedLogins: 0, lockedUntil: new Date(Date.now() + policy.lockMinutes * 60_000) } : { failedLogins: tries } });
  if (lock) await audit(tx, { user, ip: req.ip }, 'Login locked', 'User', user.id, `${tries} wrong tries`);
  return { wrong: true };
});

// A password checked before the lock was taken counts only if it is still the password.
export const samePassword = (ok, user) => (now) => (ok && now.passwordHash === user.passwordHash ? true : null);

// Asked again before a sensitive step by someone who is already signed in.
export async function confirmPassword(req, password, field = 'password', message = 'That password is not right.') {
  refuseIfLocked(req.user);
  const ok = await bcrypt.compare(String(password ?? ''), req.user.passwordHash);
  const result = await judge(req.user, req, samePassword(ok, req.user));
  if (result.locked) throw lockedError();
  if (!result.right) throw bad(message, field);
}

export async function confirmCode(req, check, onRight) {
  const result = await judge(req.user, req, check, onRight);
  if (result.locked) throw lockedError();
  if (!result.right) throw bad('That code is not right. Wait for the next one and try again.', 'code');
}
