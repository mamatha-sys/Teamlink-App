// The nominee in a partner's profile, and the end of a partner's agreement (R-13).
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { change, db } from '../db.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { account, ifsc, optDay, parse, phone, text, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { limit } from '../middleware/limits.js';
import { addNomineeBank, decideEnding, requestEnding, saveNominee } from '../services/endings.js';

const nomineeOf = (p) => (p.nomineeName ? { name: p.nomineeName, relation: p.nomineeRelation, phone: p.nomineePhone, savedOn: p.nomineeOn } : null);

export const nomineeRouter = Router();
nomineeRouter.use(signedIn('partner'));
nomineeRouter.get('/nominee', (req, res) => res.json({ nominee: nomineeOf(req.partner) }));
nomineeRouter.put('/nominee', limit('nominee', 10, 60), async (req, res) => {
  const { password, ...d } = parse(z.object({ name: text('their full name'), relation: text('how they are related to you', 60), phone, password: z.string({ error: 'Enter your password.' }).max(200) }), req.body);
  if (!await bcrypt.compare(password, req.user.passwordHash)) throw bad('That password is not right.', 'password');
  await change((tx) => saveNominee(tx, req.ctx, req.partner, d));
  res.json({ ok: true });
});

const FOUNDER = allow('SUPER_ADMIN');
const MONEY = allow('SUPER_ADMIN', 'FINANCE');
const reason = (label) => text(label, 500, 5);

export const endingRouter = Router();
endingRouter.use(signedIn('staff'));
const view = (e, userId) => ({ id: e.id, kind: e.kind, reason: e.reason, endedOn: e.endedOn, status: e.status, createdAt: e.createdAt, mine: e.requestedById === userId });

endingRouter.get('/endings', FOUNDER, async (req, res) => {
  const rows = await db.partnerEnding.findMany({ where: { status: 'DRAFT' }, include: { partner: true }, orderBy: { createdAt: 'asc' } });
  res.json(rows.map((e) => ({ ...view(e, req.user.id), partner: { name: e.partner.name, code: e.partner.code, role: e.partner.role }, nominee: nomineeOf(e.partner) })));
});
endingRouter.get('/partners/:id/ending', async (req, res) => {
  const p = await db.partner.findUnique({ where: { id: req.params.id }, include: { endings: { where: { status: { not: 'REJECTED' } } } } });
  if (!p) throw notFound();
  const claims = await db.ownershipClaim.findMany({ where: { partnerId: p.id, subjectType: 'CLIENT', tailUntil: { not: null } } });
  const clients = await db.client.findMany({ where: { id: { in: claims.map((c) => c.subjectId) } } });
  res.json({
    nominee: nomineeOf(p), ending: p.endings[0] ? view(p.endings[0], req.user.id) : null,
    continues: claims.map((c) => ({ client: clients.find((x) => x.id === c.subjectId).name, until: c.tailUntil })),
  });
});
endingRouter.post('/partners/:id/ending', FOUNDER, async (req, res) => {
  const d = parse(z.object({ kind: z.enum(['NO_CAUSE', 'CAUSE', 'PARTNER_LEFT', 'DEATH'], { error: 'Choose why it ends.' }), reason: reason('what happened'), diedOn: optDay }), req.body);
  await change((tx) => requestEnding(tx, req.ctx, req.params.id, d));
  res.status(201).json({ ok: true });
});
endingRouter.post('/endings/:id/decide', FOUNDER, async (req, res) => {
  const d = parse(z.object({ approve: z.boolean(), note: reason('what you checked') }), req.body);
  await change((tx) => decideEnding(tx, req.ctx, req.params.id, d));
  res.json({ ok: true });
});

endingRouter.post('/partners/:id/nominee-bank', MONEY, async (req, res) => {
  const d = parse(z.object({ holder: text('the account holder name'), account, accountAgain: account, ifsc }), req.body);
  if (d.account !== d.accountAgain) throw bad('The two account numbers are different.', 'accountAgain');
  if (await change((tx) => addNomineeBank(tx, req.ctx, req.params.id, d))) throw conflict('This account belongs to an employee or another partner, so it cannot be used.', { field: 'account' });
  res.status(201).json({ ok: true });
});
