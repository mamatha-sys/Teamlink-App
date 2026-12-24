// Staff: putting a candidate forward to another client, and second commissions on one position.
import { Router } from 'express';
import { change, db } from '../db.js';
import { id, parse, text, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { decidePosition, forwardView, positionReviews, putForward } from '../services/forward.js';
import { autoConsentLink } from '../services/sms.js';

export const forwardRouter = Router();
forwardRouter.use(signedIn('staff'));
const FOUNDER = allow('SUPER_ADMIN');
const HIRING = allow('SUPER_ADMIN', 'RECRUITER');

forwardRouter.get('/applications/:id/forward', HIRING, async (req, res) => res.json(await forwardView(db, req.params.id)));
forwardRouter.post('/applications/:id/forward', HIRING, async (req, res) => {
  const d = parse(z.object({ jobId: id, note: text('why this job suits them', 500, 3) }), req.body);
  const s = await change((tx) => putForward(tx, req.ctx, req.params.id, d));
  await autoConsentLink(req.ctx, s.id);
  res.status(201).json({ id: s.id, code: s.code });
});

forwardRouter.get('/position-reviews', FOUNDER, async (req, res) => res.json(await positionReviews(db, req.user.id)));
forwardRouter.post('/applications/:id/position-review', FOUNDER, async (req, res) => {
  const d = parse(z.object({ approve: z.boolean(), note: text('the reason for your decision', 500, 5) }), req.body);
  await change((tx) => decidePosition(tx, req.ctx, req.params.id, d));
  res.json({ ok: true });
});
