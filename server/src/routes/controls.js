import { Router } from 'express';
import { change } from '../db.js';
import { bad, conflict } from '../lib/errors.js';
import { upload } from '../lib/files.js';
import { parse, text, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { confirmSent, markTest } from '../services/controls.js';

// Sits in front of the staff router, so each route signs in for itself.
export const controlsRouter = Router();
const FOUNDER = [signedIn('staff'), allow('SUPER_ADMIN')];
const MONEY = [signedIn('staff'), allow('SUPER_ADMIN', 'FINANCE')];

controlsRouter.post('/test-records/:type/:id', FOUNDER, async (req, res) => {
  const d = parse(z.object({ reason: text('why', 500, 3) }), req.body);
  await change((tx) => markTest(tx, req.ctx, req.params.type, req.params.id, d.reason));
  res.json({ ok: true });
});

controlsRouter.post('/runs/:id/sent', MONEY, upload.single('file'), async (req, res) => {
  if (!req.file) throw bad('Attach the file you gave to the bank.', 'file');
  if (!await change((tx) => confirmSent(tx, req.ctx, req.params.id, req.file.buffer))) throw conflict('This is not the approved file. Do not pay it. Download the bank file again, and tell the Super Admin.', { field: 'file' });
  res.json({ ok: true });
});
