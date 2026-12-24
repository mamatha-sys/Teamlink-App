import { AppError, forbidden } from '../lib/errors.js';
import { readSession } from '../services/sessions.js';

export const MFA_ROLES = ['SUPER_ADMIN', 'RECRUITER', 'FINANCE', 'FRAUD_REVIEWER'];

const signedOut = () => new AppError(401, 'Please sign in again.', { signedOut: true });

export function signedIn(area, { beforeSetup = false } = {}) {
  return async (req, res, next) => {
    const s = await readSession(req, area);
    if (!s) throw signedOut();
    req.session = s;
    req.user = s.user;
    req.partner = s.user.partner;
    req.ctx = { user: s.user, ip: req.ip, deviceId: req.deviceId };
    if (!beforeSetup) {
      if (s.user.mfaEnabledAt && !s.mfaPassed) throw new AppError(403, 'Enter your sign-in code first.', { step: 'code' });
      if (s.user.mustChangePassword) throw new AppError(403, 'Choose a new password first.', { step: 'password' });
      if (MFA_ROLES.includes(s.user.role) && !s.user.mfaEnabledAt) throw new AppError(403, 'Set up two-step sign-in first.', { step: 'enrol' });
    }
    next();
  };
}

export const allow = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) throw forbidden('Your role does not include this action.');
  next();
};

export const activePartner = (...roles) => (req, res, next) => {
  if (req.partner.status !== 'ACTIVE') throw forbidden('Your account is waiting for verification by TeamLink.');
  if (roles.length && !roles.includes(req.partner.role)) throw forbidden('This is not part of your partner role.');
  next();
};
