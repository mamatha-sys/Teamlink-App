import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { randomToken } from './lib/crypto.js';
import { AppError, bad, forbidden, forLog, notFound } from './lib/errors.js';
import { apiHost, pageHost } from './middleware/hosts.js';
import { limit } from './middleware/limits.js';
import { conductPartner, conductPublic, conductStaff } from './routes/conduct.js';
import { authRouter } from './routes/auth.js';
import { health } from './routes/health.js';
import { callsRouter } from './routes/calls.js';
import { nameChecksRouter } from './routes/nameChecks.js';
import { monthlyRouter } from './routes/monthly.js';
import { endingRouter, nomineeRouter } from './routes/endings.js';
import { forwardRouter } from './routes/forward.js';
import { clientCareRouter } from './routes/client-care.js';
import { moneyChecksRouter } from './routes/moneychecks.js';
import { controlsRouter } from './routes/controls.js';
import { partnerRouter } from './routes/partner.js';
import { privacyRouter, yourDataRouter } from './routes/privacy.js';
import { passwordRouter } from './routes/password.js';
import { publicRouter } from './routes/public.js';
import { riskRouter } from './routes/risk.js';
import { partnerScreeningRouter, staffScreeningRouter } from './routes/screening.js';
import { staffRouter } from './routes/staff.js';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');

export function createApp() {
  if (`${path.resolve(config.storageDir)}${path.sep}`.startsWith(`${webDir}${path.sep}`)) throw new Error('STORAGE_DIR must be outside web/dist: everything in there is public.');
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], styleSrc: ["'self'", "'unsafe-inline'"], objectSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"] },
    },
    referrerPolicy: { policy: 'no-referrer' }, // consent links carry a secret in the address
  }));

  app.use((req, res, next) => {
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (req.originalUrl.includes('%00')) throw bad('The address could not be read.');
    next();
  });

  app.get('/api/health', health);

  const api = express.Router();
  api.use(apiHost);
  api.use(limit('api', 1200, 15));
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Another site cannot add this header, so it cannot act with a visitor's cookie.
    if (!['GET', 'HEAD'].includes(req.method) && req.get('x-teamlink') !== '1') throw forbidden('This request did not come from the portal.');
    next();
  });
  api.use(express.json({ limit: '100kb' }), cookieParser());
  api.use((req, res, next) => {
    // Recognises a browser again, to notice one person behind two roles. It opens nothing.
    const known = req.cookies.tl_device;
    req.deviceId = /^[\w-]{22}$/.test(known ?? '') ? known : randomToken(16);
    if (known !== req.deviceId) res.cookie('tl_device', req.deviceId, { httpOnly: true, sameSite: 'strict', secure: config.production, maxAge: 365 * 86_400_000 });
    next();
  });
  api.use('/auth/partner/password', passwordRouter);
  api.use('/auth', authRouter);
  api.use('/public', publicRouter, conductPublic);
  api.use('/partner/screening', partnerScreeningRouter);
  api.use('/staff/screening', staffScreeningRouter);
  api.use('/partner', partnerRouter, conductPartner);
  api.use('/staff/risk', riskRouter);
  api.use('/staff/calls', callsRouter);
  api.use('/staff/name-checks', nameChecksRouter);
  api.use('/staff/monthly-check', monthlyRouter);
  api.use('/partner', nomineeRouter);
  api.use('/your-data', yourDataRouter);
  api.use('/staff/privacy', privacyRouter);
  api.use('/staff/money-checks', moneyChecksRouter);
  api.use('/staff', controlsRouter);
  api.use('/staff', staffRouter, conductStaff);
  api.use('/staff', endingRouter);
  api.use('/staff', forwardRouter);
  api.use('/staff', clientCareRouter);
  api.use(() => { throw notFound(); });
  app.use('/api', api);

  if (fs.existsSync(webDir)) {
    app.use(express.static(webDir, { index: false }));
    app.get(/.*/, pageHost, (req, res) => res.sendFile(path.join(webDir, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The file is bigger than 5 MB.' : 'The file could not be read.', field: 'file' });
    if (err.code === 'P2002') return res.status(409).json({ error: 'Someone else just saved the same thing. Refresh and check.' });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'The request could not be read.' });
    console.error(req.method, req.route?.path ?? '', forLog(err)); // the route, not the address: consent links are secret
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });
  return app;
}
