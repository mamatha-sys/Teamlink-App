import { config, policy } from '../config.js';
import { db } from '../db.js';
import { randomToken, sha256 } from '../lib/crypto.js';

export const PARTNER_ROLES = ['CAP', 'FR', 'CR', 'CORP'];
export const areaOf = (user) => (user.partnerId ? 'partner' : 'staff');

const cookieName = (area) => `${config.production ? '__Host-' : ''}tl_${area}`;
const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.production, path: '/' };

export async function startSession(tx, res, req, user, mfaPassed) {
  const token = randomToken();
  const old = req.cookies?.[cookieName(areaOf(user))];
  if (old) await tx.session.updateMany({ where: { id: sha256(old), revokedAt: null }, data: { revokedAt: new Date() } });
  const expiresAt = new Date(Date.now() + policy.sessionHours * 3_600_000);
  await tx.session.create({
    data: { id: sha256(token), userId: user.id, mfaPassed, expiresAt, ip: req.ip, deviceId: req.deviceId, userAgent: String(req.get('user-agent') || '').slice(0, 200) },
  });
  res.cookie(cookieName(areaOf(user)), token, { ...cookieOptions, expires: expiresAt });
}

// A new cookie after the code or a new password, so an older copy of the cookie is worth nothing.
export async function renewSession(tx, res, req, data = {}) {
  const token = randomToken();
  await tx.session.update({ where: { id: req.session.id }, data: { ...data, id: sha256(token) } });
  res.cookie(cookieName(areaOf(req.user)), token, { ...cookieOptions, expires: req.session.expiresAt });
}

export async function readSession(req, area) {
  const token = req.cookies?.[cookieName(area)];
  if (!token) return null;
  const s = await db.session.findUnique({ where: { id: sha256(token) }, include: { user: { include: { partner: true } } } });
  const now = Date.now();
  const idle = area === 'staff' ? policy.staffIdleMinutes : policy.partnerIdleMinutes;
  if (!s || s.revokedAt || s.expiresAt.getTime() <= now || now - s.lastSeenAt.getTime() > idle * 60_000) return null;
  if (s.user.status !== 'ACTIVE' || areaOf(s.user) !== area) return null;
  if (now - s.lastSeenAt.getTime() > 30_000) await db.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date() } });
  return s;
}

export const clearCookie = (res, area) => res.clearCookie(cookieName(area), cookieOptions);

export const endSessions = (tx, userId, exceptId) => tx.session.updateMany({
  where: { userId, revokedAt: null, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
  data: { revokedAt: new Date() },
});
