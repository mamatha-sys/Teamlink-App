import bcrypt from 'bcryptjs';
import { Router } from 'express';
import QRCode from 'qrcode';
import { policy } from '../config.js';
import { change, db, nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { decrypt, encrypt, lookupHash, referralCode } from '../lib/crypto.js';
import { addDays, today, ymd } from '../lib/dates.js';
import { AppError, bad, conflict, notFound } from '../lib/errors.js';
import { emailKey, phoneKey } from '../lib/normalize.js';
import { smsOn } from '../lib/sms.js';
import { matchCode, newSecret } from '../lib/totp.js';
import { day, email, optText, parse, password, phone, text, yes, z } from '../lib/validate.js';
import { limit } from '../middleware/limits.js';
import { MFA_ROLES, signedIn } from '../middleware/auth.js';
import { signal, staffMatch } from '../services/fraud.js';
import { mailNewDevice } from '../services/mail.js';
import { checkSignIn, flaggedContact } from '../services/signals-submission.js';
import { recordAcceptance } from '../services/acceptance.js';
import { blocked } from '../services/blocklist.js';
import { addConnection, companyLines } from '../services/conduct.js';
import { newCode, sendCode, wrongCode } from '../services/sms.js';
import { areaOf, clearCookie, endSessions, renewSession, startSession } from '../services/sessions.js';
import { confirmCode, confirmPassword, judge, samePassword } from '../services/signin.js';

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
  name: text('your full name, as on your PAN'), dob: day('your date of birth'), phone, email, city: optText(80), password, code: optText(10),
  notRelated: yes('You can join only if you are not a TeamLink employee, a recent employee or a relative of one.'),
  clientWork: optText(2000), // companies where the partner or a relative works, one on each line
  terms: yes('Please accept the partner terms.'), termsHash: z.string().max(64).optional(),
});

authRouter.post('/partner/register', limit('register', 20, 60), async (req, res) => {
  const d = parse(registration, req.body);
  if (d.dob > addDays(today(), -18 * 365.25)) throw bad('You must be 18 or older.', 'dob');
  const passwordHash = smsOn() && !d.code ? null : await hashPassword(d.password); // not needed yet when a code comes first
  const ctx = { actorName: 'New partner', ip: req.ip, deviceId: req.deviceId, userAgent: String(req.get('user-agent') || '').slice(0, 200) };
  // One answer for an employee, an existing partner and a blocked one, so nobody can look up any of them.
  const no = () => new AppError(403, 'We cannot register this phone or email. If you already have an account, sign in. Otherwise contact TeamLink.');
  // Gives back an error, a code to send, or nothing when the account is made.
  const result = await change(async (tx) => {
    const related = await staffMatch(tx, { phoneKey: phoneKey(d.phone), email: d.email });
    if (related) {
      await signal(tx, ctx, { code: 'STAFF_CONTACT', key: `${lookupHash('phone', phoneKey(d.phone)).slice(0, 16)}:${ymd(today())}`, evidence: `A new registration used the phone or email of ${related}` });
      return no();
    }
    if (await flaggedContact(tx, ctx, { name: d.name, phoneKey: phoneKey(d.phone), emailKey: emailKey(d.email) })) return no();
    if (await blocked(tx, 'DEVICE', req.deviceId)) {
      await signal(tx, ctx, { code: 'BLOCKED_BACK', key: `${req.deviceId}:${ymd(today())}`, evidence: `${d.name} tried to register from the device of a removed partner` });
      return no();
    }
    const taken = await tx.partner.findFirst({ where: { OR: [{ phoneKey: phoneKey(d.phone) }, { emailKey: emailKey(d.email) }] } })
      || await tx.user.findUnique({ where: { email: d.email } });
    if (taken) return no();
    if (smsOn()) {
      const about = { purpose: 'REGISTER', phoneKey: phoneKey(d.phone) };
      if (!d.code) return newCode(tx, ctx, about);
      const problem = await wrongCode(tx, about, d.code);
      if (problem) return problem;
    }
    const partner = await tx.partner.create({
      data: {
        code: await nextCode(tx, 'partner', 'PTR', 4), role: d.role, name: d.name, dob: d.dob, phone: d.phone, phoneKey: phoneKey(d.phone), email: d.email, emailKey: emailKey(d.email), city: d.city,
        tdsBp: policy.defaultTdsBp, referralCode: referralCode(), termsVersion: policy.partnerTermsVersion, termsAt: new Date(), declaredAt: new Date(), phoneVerifiedAt: smsOn() ? new Date() : null,
      },
    });
    const user = await tx.user.create({ data: { name: d.name, email: d.email, phoneKey: phoneKey(d.phone), passwordHash, role: d.role, partnerId: partner.id } });
    await audit(tx, ctx, 'Partner registered', 'Partner', partner.id, `${partner.code}: ${d.role}`);
    await recordAcceptance(tx, ctx, 'PARTNER_TERMS', { textHash: d.termsHash }, { partnerId: partner.id });
    for (const c of companyLines(d.clientWork)) await addConnection(tx, ctx, partner, c);
    await startSession(tx, res, req, user, false);
    await checkSignIn(tx, ctx, partner, req.deviceId);
    return null;
  });
  if (result instanceof AppError) throw result;
  if (result) return res.status(202).json(await sendCode(result));
  return res.status(201).json({ ok: true });
});

// ---- sign in -------------------------------------------------------------------
// The same for an unknown email and a locked login, so a stranger cannot find out who has an account.
const WRONG = `Wrong email or password. After ${policy.maxFailedLogins} wrong tries a login is locked for ${policy.lockMinutes} minutes.`;

authRouter.post('/:area/login', limit('login', 20, 15), async (req, res) => {
  const d = parse(z.object({ email: z.string().max(160), password: z.string().max(200) }), req.body);
  const user = await db.user.findUnique({ where: { email: d.email.trim().toLowerCase() }, include: { partner: true } });
  const usable = user && areaOf(user) === req.params.area;
  const ok = await bcrypt.compare(d.password, usable ? user.passwordHash : dummyHash);
  if (!usable) throw new AppError(401, WRONG);
  const result = await judge(user, req, samePassword(ok, user), async (tx) => {
    if (user.status !== 'ACTIVE') throw new AppError(403, 'This login is switched off. Contact TeamLink.');
    if (user.mustChangePassword && user.tempPasswordUntil && user.tempPasswordUntil < new Date()) throw new AppError(403, 'This temporary password has expired. Ask the Super Admin for a new one.');
    if ((await tx.user.findUnique({ where: { id: user.id } })).status !== 'ACTIVE') throw new AppError(403, 'This login is switched off. Contact TeamLink.');
    await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), ...(user.mfaEnabledAt ? {} : { failedLogins: 0 }) } });
    await mailNewDevice(tx, user, req.deviceId);
    await startSession(tx, res, req, user, false);
    if (user.partner) await checkSignIn(tx, { user, ip: req.ip }, user.partner, req.deviceId);
    await audit(tx, { user, ip: req.ip }, 'Signed in', 'User', user.id, user.mfaEnabledAt ? 'Password accepted, code still needed' : null);
  });
  if (!result.right) throw new AppError(401, WRONG);
  res.json(profile(user, { mfaPassed: false }));
});

authRouter.get('/:area/me', session({ beforeSetup: true }), (req, res) => res.json(profile(req.user, req.session)));

authRouter.post('/:area/logout', session({ beforeSetup: true }), async (req, res) => {
  await db.session.update({ where: { id: req.session.id }, data: { revokedAt: new Date() } });
  clearCookie(res, req.params.area);
  res.json({ ok: true });
});

// ---- two-step sign-in --------------------------------------------------------------
const codeFor = (req) => (user) => (user.mfaSecretEnc ? matchCode(decrypt(user.mfaSecretEnc), req.body?.code, user.mfaLastStep) : null);

authRouter.post('/:area/code', session({ beforeSetup: true }), async (req, res) => {
  if (!req.user.mfaEnabledAt) throw bad('Two-step sign-in is not set up.');
  await confirmCode(req, codeFor(req), async (tx, step) => {
    await tx.user.update({ where: { id: req.user.id }, data: { mfaLastStep: step, failedLogins: 0 } });
    await renewSession(tx, res, req, { mfaPassed: true });
  });
  res.json(profile(req.user, { mfaPassed: true }));
});

authRouter.post('/:area/two-step/start', session({ beforeSetup: true }), async (req, res) => {
  if (req.user.mfaEnabledAt) throw conflict('Two-step sign-in is already on.');
  await confirmPassword(req, req.body?.password);
  const secret = newSecret();
  await db.user.update({ where: { id: req.user.id }, data: { mfaSecretEnc: encrypt(secret) } });
  const uri = `otpauth://totp/${encodeURIComponent(`TeamLink Referral:${req.user.email}`)}?secret=${secret}&issuer=${encodeURIComponent('TeamLink Referral')}`;
  res.json({ secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
});

authRouter.post('/:area/two-step/confirm', session({ beforeSetup: true }), async (req, res) => {
  if (req.user.mfaEnabledAt || !req.user.mfaSecretEnc) throw conflict('Start the set-up again.');
  await confirmCode(req, codeFor(req), async (tx, step) => {
    await tx.user.update({ where: { id: req.user.id }, data: { mfaEnabledAt: new Date(), mfaLastStep: step, failedLogins: 0 } });
    await renewSession(tx, res, req, { mfaPassed: true });
    await audit(tx, req.ctx, 'Two-step sign-in turned on', 'User', req.user.id);
  });
  res.json({ ok: true });
});

authRouter.post('/:area/password', session({ beforeSetup: true }), async (req, res) => {
  if (req.user.mfaEnabledAt && !req.session.mfaPassed) throw new AppError(403, 'Enter your sign-in code first.', { step: 'code' });
  const d = parse(z.object({ current: z.string().max(200), next: password }), req.body);
  await confirmPassword(req, d.current, 'current', 'Your current password is not right.');
  if (d.current === d.next) throw bad('Choose a password you have not used before.', 'next');
  const passwordHash = await hashPassword(d.next);
  await change(async (tx) => {
    await tx.user.update({ where: { id: req.user.id }, data: { passwordHash, mustChangePassword: false, tempPasswordUntil: null, failedLogins: 0 } });
    await endSessions(tx, req.user.id, req.session.id);
    await renewSession(tx, res, req);
    await audit(tx, req.ctx, 'Password changed', 'User', req.user.id);
  });
  res.json({ ok: true });
});
