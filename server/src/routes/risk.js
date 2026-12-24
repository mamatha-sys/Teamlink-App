// The risk scan button, and alerts about employees.
import { Router } from 'express';
import { change, db } from '../db.js';
import { audit } from '../lib/audit.js';
import { parse, text, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { reviewStaffAlert, scanOutcomes, STAFF_SIGNALS } from '../services/signals-outcome.js';

export const riskRouter = Router();
riskRouter.use(signedIn('staff'));
const FOUNDER = allow('SUPER_ADMIN');

riskRouter.post('/scan', allow('SUPER_ADMIN', 'FRAUD_REVIEWER'), async (req, res) => {
  const found = await scanOutcomes(req.ctx);
  await change((tx) => audit(tx, req.ctx, 'Risk scan run', 'FraudSignal', null, `${found} new partner alerts`));
  res.json({ found });
});

// Nobody sees an alert about themselves, not even a Super Admin.
riskRouter.get('/staff-alerts', FOUNDER, async (req, res) => {
  const rows = await db.staffAlert.findMany({ where: { NOT: { userId: req.user.id } }, orderBy: [{ reviewedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }], take: 200 });
  const users = await db.user.findMany({ where: { id: { in: rows.flatMap((a) => [a.userId, a.reviewedById]).filter(Boolean) } }, select: { id: true, name: true, role: true } });
  const who = (id) => users.find((u) => u.id === id);
  res.json(rows.map((a) => ({
    id: a.id, title: STAFF_SIGNALS[a.code][0], points: a.points, evidence: a.evidence, createdAt: a.createdAt, employee: { name: who(a.userId)?.name, role: who(a.userId)?.role },
    review: a.reviewedAt && { note: a.reviewNote, by: who(a.reviewedById)?.name, at: a.reviewedAt },
  })));
});
riskRouter.post('/staff-alerts/:id/review', FOUNDER, async (req, res) => {
  const d = parse(z.object({ note: text('what you checked', 500, 5) }), req.body);
  await change((tx) => reviewStaffAlert(tx, req.ctx, req.params.id, d.note));
  res.json({ ok: true });
});
