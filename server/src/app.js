import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { db } from './db.js';
import { randomToken } from './lib/crypto.js';
import { AppError, forbidden, notFound } from './lib/errors.js';
import { limit } from './middleware/limits.js';
import { authRouter } from './routes/auth.js';
import { partnerRouter } from './routes/partner.js';
import { publicRouter } from './routes/public.js';
import { staffRouter } from './routes/staff.js';

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');

export function createApp() {
  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], styleSrc: ["'self'", "'unsafe-inline'"], objectSrc: ["'none'"], baseUri: ["'none'"], frameAncestors: ["'none'"], formAction: ["'self'"] },
    },
    referrerPolicy: { policy: 'no-referrer' }, // consent links carry a secret in the address
  }));

  app.get('/api/health', async (req, res) => { await db.$queryRaw`SELECT 1`; res.json({ ok: true }); });

  const api = express.Router();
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
  api.use('/auth', authRouter);
  api.use('/public', publicRouter);
  api.use('/partner', partnerRouter);
  api.use('/staff', staffRouter);
  api.use(() => { throw notFound(); });
  app.use('/api', api);

  if (fs.existsSync(webDir)) {
    app.use(express.static(webDir, { index: false }));
    app.get(/.*/, (req, res) => res.sendFile(path.join(webDir, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The file is bigger than 5 MB.' : 'The file could not be read.', field: 'file' });
    if (err.code === 'P2002') return res.status(409).json({ error: 'Someone else just saved the same thing. Refresh and check.' });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'The request could not be read.' });
    console.error(req.method, req.route?.path ?? '', err); // the route, not the address: consent links are secret
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });
  return app;
}
