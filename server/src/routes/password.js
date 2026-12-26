// "Forgot password" for partners. Both answers are the same whether or not the email has an account.
import { Router } from 'express';
import { change } from '../db.js';
import { audit } from '../lib/audit.js';
import { AppError, bad, forLog } from '../lib/errors.js';
import { smsOn } from '../lib/sms.js';
import { email, parse, password, text, z } from '../lib/validate.js';
import { limit } from '../middleware/limits.js';
import { endSessions } from '../services/sessions.js';
import { newCode, sendCode, wrongCode } from '../services/sms.js';
import { hashPassword } from './auth.js';

export const passwordRouter = Router();
const needsSms = (req, res, next) => {
  if (!smsOn()) throw new AppError(409, 'Contact TeamLink to get a new password.');
  next();
};

const partnerLogin = (tx, address) => tx.user.findFirst({ where: { email: address, status: 'ACTIVE', NOT: { partnerId: null } }, include: { partner: true } });
const codeFor = (user) => ({ purpose: 'PASSWORD', phoneKey: user.partner.phoneKey, subject: user.id });

passwordRouter.post('/forgot', needsSms, limit('forgot', 10, 60), async (req, res) => {
  const d = parse(z.object({ email }), req.body);
  const ctx = { actorName: 'Forgot password', ip: req.ip, deviceId: req.deviceId };
  // Answered first, so the time taken does not show whether there is an account.
  res.json({ ok: true });
  try {
    const message = await change(async (tx) => {
      const user = await partnerLogin(tx, d.email);
      return user && newCode(tx, ctx, { ...codeFor(user), partnerId: user.partnerId });
    });
    if (message) await sendCode(message);
  } catch (err) {
    if (!(err instanceof AppError)) console.error('Password code not sent:', forLog(err));
  }
});

passwordRouter.post('/reset', needsSms, limit('reset', 20, 60), async (req, res) => {
  const d = parse(z.object({ email, code: text('the code from the SMS', 10), password }), req.body);
  const passwordHash = await hashPassword(d.password);
  const wrong = await change(async (tx) => {
    const user = await partnerLogin(tx, d.email);
    if (!user || await wrongCode(tx, codeFor(user), d.code)) return true;
    // Two-step sign-in stays on, and so does its lock: a code by SMS alone must not get past it.
    await tx.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false, tempPasswordUntil: null, ...(user.mfaEnabledAt ? {} : { failedLogins: 0, lockedUntil: null }) } });
    await endSessions(tx, user.id);
    await audit(tx, { user, ip: req.ip }, 'Password reset with a code by SMS', 'User', user.id);
    return false;
  });
  if (wrong) throw bad('That code is not right, or it is too old. Check it, or ask for a new one.', 'code');
  res.json({ ok: true });
});
