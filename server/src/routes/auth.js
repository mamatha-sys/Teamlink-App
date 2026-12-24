import bcrypt from 'bcryptjs';
import { Router } from 'express';
import QRCode from 'qrcode';
import { policy } from '../config.js';
import { change, db, nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { decrypt, encrypt, referralCode } from '../lib/crypto.js';
import { addDays, today, ymd } from '../lib/dates.js';
import { AppError, bad, conflict, notFound } from '../lib/errors.js';
import { emailKey, phoneKey } from '../lib/normalize.js';
import { matchCode, newSecret } from '../lib/totp.js';
import { day, email, optText, parse, password, phone, text, yes, z } from '../lib/validate.js';
import { limit } from '../middleware/limits.js';
import { MFA_ROLES, signedIn } from '../middleware/auth.js';
import { checkDevice, signal, staffMatch } from '../services/fraud.js';
import { areaOf, clearCookie, endSessions, startSession } from '../services/sessions.js';

export const hashPassword = (p) => bcrypt.hash(p, 12);
const dummyHash = bcrypt.hashSync('no such account', 12);

export const authRouter = Router();

authRouter.param('area', (req, res, next, area) => (['staff', 'partner'].includes(area) ? next() : next(notFound())));
const session = (options) => (req, res, next) => signedIn(req.params.area, options)(req, res, next);

function profile(user, s) {
  const step = user.mfaEnabledAt && !s.mfaPassed ? 'code' : user.mustChangePassword ? 'password' : MFA_ROLES.includes(user.role) && !user.mfaEnabledAt ? 'enrol' : null;
  return { id: user.id, name: user.name, email: user.email, role: user.role, step, twoStep: !!user.mfaEnabledAt, partnerStatus: user.partner?.status };
}

// ---- partner registration ----------------------------------------------------
const registration = z.object({
  role: z.enum(['CAP', 'FR', 'CR', 'CORP'], { error: 'Choose how you want to work with TeamLink.' }),
  name: text('your full name, as on your PAN'), dob: day('your date of birth'), phone, email, city: optText(80), password,
  notRelated: yes('You can join only if you are not a TeamLink employee, a recent employee or a relative of one.'),
  terms: yes('Please accept the partner terms.'),
});

authRouter.post('/partner/register', limit('register', 10, 60), async (req, res) => {
  const d = parse(registration, req.body);
  if (d.dob > addDays(today(), -18 * 365.25)) throw bad('You must be 18 or older.', 'dob');
  const passwordHash = await hashPassword(d.password);
  const ctx = { actorName: `${d.name} (new partner)`, ip: req.ip, deviceId: req.deviceId };
  const staff = await change(async (tx) => {
    const related = await staffMatch(tx, { phoneKey: phoneKey(d.phone), email: d.email });
    if (related) {
      await signal(tx, ctx, { code: 'STAFF_CONTACT', key: `${phoneKey(d.phone)}:${ymd(today())}`, evidence: `${d.name} tried to register with the phone or email of ${related}` });
      return true;
    }
    const taken = await tx.partner.findFirst({ where: { OR: [{ phoneKey: phoneKey(d.phone) }, { emailKey: emailKey(d.email) }] } })
      || await tx.user.findUnique({ where: { email: d.email } });
    if (taken) throw conflict('An account with this phone or email already exists. Sign in instead, or contact TeamLink.');
    const partner = await tx.partner.create({
      data: {
        code: await nextCode(tx, 'partner', 'PTR', 4), role: d.role, name: d.name, dob: d.dob, phone: d.phone, phoneKey: phoneKey(d.phone), email: d.email, emailKey: emailKey(d.email), city: d.city,
        tdsBp: policy.defaultTdsBp, referralCode: referralCode(), termsVersion: policy.partnerTermsVersion, termsAt: new Date(), declaredAt: new Date(),
      },
    });
    const user = await tx.user.create({ data: { name: d.name, email: d.email, phoneKey: phoneKey(d.phone), passwordHash, role: d.role, partnerId: partner.id } });
    await audit(tx, ctx, 'Partner registered', 'Partner', partner.id, `${partner.code}: ${d.role}`);
    await startSession(tx, res, req, user, false);
    await checkDevice(tx, ctx, partner, req.deviceId);
    return false;
  });
  if (staff) throw new AppError(403, 'This registration cannot be accepted. Contact TeamLink.');
  res.status(201).json({ ok: true });
});

// ---- sign in -------------------------------------------------------------------
const WRONG = 'Wrong email or password.';

async function countFailure(user, req) {
  await change(async (tx) => {
    const { failedLogins } = await tx.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 } } });
    if (failedLogins < policy.maxFailedLogins) return;
    await tx.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: new Date(Date.now() + policy.lockMinutes * 60_000) } });
    await audit(tx, { user, ip: req.ip }, 'Login locked', 'User', user.id, `${policy.maxFailedLogins} wrong tries`);
  });
}
const refuseIfLocked = (user) => {
  if (user.lockedUntil > new Date()) throw new AppError(423, `Too many wrong tries. This login is locked for up to ${policy.lockMinutes} minutes.`);
};

authRouter.post('/:area/login', limit('login', 20, 15), async (req, res) => {
  const d = parse(z.object({ email: z.string().max(160), password: z.string().max(200) }), req.body);
  const user = await db.user.findUnique({ where: { email: d.email.trim().toLowerCase() }, include: { partner: true } });
  const usable = user && areaOf(user) === req.params.area;
  if (usable) refuseIfLocked(user);
  const ok = await bcrypt.compare(d.password, usable ? user.passwordHash : dummyHash);
  if (!usable) throw new AppError(401, WRONG);
  if (!ok) {
    await countFailure(user, req);
    throw new AppError(401, WRONG);
  }
  if (user.status !== 'ACTIVE') throw new AppError(403, 'This login is switched off. Contact TeamLink.');
  await change(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), ...(user.mfaEnabledAt ? {} : { failedLogins: 0 }) } });
    await startSession(tx, res, req, user, false);
    if (user.partner) await checkDevice(tx, { user, ip: req.ip }, user.partner, req.deviceId);
    await audit(tx, { user, ip: req.ip }, 'Signed in', 'User', user.id, user.mfaEnabledAt ? 'Password accepted, code still needed' : null);
  });
  res.json(profile(user, { mfaPassed: false }));
});

authRouter.get('/:area/me', session({ beforeSetup: true }), (req, res) => res.json(profile(req.user, req.session)));

authRouter.post('/:area/logout', session({ beforeSetup: true }), async (req, res) => {
  await db.session.update({ where: { id: req.session.id }, data: { revokedAt: new Date() } });
  clearCookie(res, req.params.area);
  res.json({ ok: true });
});

// ---- two-step sign-in --------------------------------------------------------------
async function acceptCode(req, secret, code) {
  refuseIfLocked(req.user);
  const step = matchCode(secret, code, req.user.mfaLastStep);
  if (step == null) {
    await countFailure(req.user, req);
    throw bad('That code is not right. Wait for the next one and try again.', 'code');
  }
  return step;
}

authRouter.post('/:area/code', session({ beforeSetup: true }), async (req, res) => {
  if (!req.user.mfaEnabledAt) throw bad('Two-step sign-in is not set up.');
  const step = await acceptCode(req, decrypt(req.user.mfaSecretEnc), req.body?.code);
  await db.$transaction([
    db.user.update({ where: { id: req.user.id }, data: { mfaLastStep: step, failedLogins: 0 } }),
    db.session.update({ where: { id: req.session.id }, data: { mfaPassed: true } }),
  ]);
  res.json(profile(req.user, { mfaPassed: true }));
});

authRouter.post('/:area/two-step/start', session({ beforeSetup: true }), async (req, res) => {
  if (req.user.mfaEnabledAt) throw conflict('Two-step sign-in is already on.');
  if (!await bcrypt.compare(String(req.body?.password || ''), req.user.passwordHash)) {
    await countFailure(req.user, req);
    throw bad('That password is not right.', 'password');
  }
  const secret = newSecret();
  await db.user.update({ where: { id: req.user.id }, data: { mfaSecretEnc: encrypt(secret) } });
  const uri = `otpauth://totp/${encodeURIComponent(`TeamLink Referral:${req.user.email}`)}?secret=${secret}&issuer=${encodeURIComponent('TeamLink Referral')}`;
  res.json({ secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
});

authRouter.post('/:area/two-step/confirm', session({ beforeSetup: true }), async (req, res) => {
  if (req.user.mfaEnabledAt || !req.user.mfaSecretEnc) throw conflict('Start the set-up again.');
  const step = await acceptCode(req, decrypt(req.user.mfaSecretEnc), req.body?.code);
  await change(async (tx) => {
    await tx.user.update({ where: { id: req.user.id }, data: { mfaEnabledAt: new Date(), mfaLastStep: step, failedLogins: 0 } });
    await tx.session.update({ where: { id: req.session.id }, data: { mfaPassed: true } });
    await audit(tx, req.ctx, 'Two-step sign-in turned on', 'User', req.user.id);
  });
  res.json({ ok: true });
});

authRouter.post('/:area/password', session({ beforeSetup: true }), async (req, res) => {
  if (req.user.mfaEnabledAt && !req.session.mfaPassed) throw new AppError(403, 'Enter your sign-in code first.', { step: 'code' });
  refuseIfLocked(req.user);
  const d = parse(z.object({ current: z.string().max(200), next: password }), req.body);
  if (!await bcrypt.compare(d.current, req.user.passwordHash)) {
    await countFailure(req.user, req);
    throw bad('Your current password is not right.', 'current');
  }
  if (d.current === d.next) throw bad('Choose a password you have not used before.', 'next');
  const passwordHash = await hashPassword(d.next);
  await change(async (tx) => {
    await tx.user.update({ where: { id: req.user.id }, data: { passwordHash, mustChangePassword: false, failedLogins: 0 } });
    await endSessions(tx, req.user.id, req.session.id);
    await audit(tx, req.ctx, 'Password changed', 'User', req.user.id);
  });
  res.json({ ok: true });
});
