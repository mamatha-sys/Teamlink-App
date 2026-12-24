// "Your data": the public form, and the staff screens behind it.
import { Router } from 'express';
import { change, db } from '../db.js';
import { today } from '../lib/dates.js';
import { FOR_THE_LAWYER, accepted, missingDetails, pages, REVIEWED } from '../legal.js';
import { optDay, optEmail, optText, parse, phone, text, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { limit } from '../middleware/limits.js';
import { findAcceptances } from '../services/acceptance.js';
import { checkIdentity, closeRequest, copyFor, correct, erase, receiveRequest, recordsFor, withdraw } from '../services/privacy.js';
import { eraseAndDiscard } from '../services/retention.js';

export const yourDataRouter = Router();
// The answer is the same whether or not we hold anything, so nobody can test other people's numbers.
yourDataRouter.post('/', limit('your-data', 5, 60), async (req, res) => {
  const d = parse(z.object({ kind: z.enum(['SEE', 'CORRECT', 'ERASE', 'WITHDRAW'], { error: 'Choose what you want.' }), name: text('your full name'), phone, email: optEmail, message: optText(1000) }), req.body);
  const r = await change((tx) => receiveRequest(tx, { actorName: 'Your data page' }, d));
  res.status(201).json({ code: r.code, dueOn: r.dueOn });
});

export const privacyRouter = Router();
privacyRouter.use(signedIn('staff'), allow('SUPER_ADMIN', 'RECRUITER'));

const ok = (res) => res.json({ ok: true });
const records = z.array(z.string().max(80), { error: 'Choose the records that belong to this person.' }).max(100);

privacyRouter.get('/requests', async (req, res) => {
  const rows = await db.privacyRequest.findMany({ orderBy: [{ status: 'asc' }, { dueOn: 'asc' }], take: 500 });
  const users = new Map((await db.user.findMany({ where: { partnerId: null }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  res.json(rows.map((r) => ({
    id: r.id, code: r.code, kind: r.kind, name: r.name, phone: r.phone, email: r.email, message: r.message, status: r.status, dueOn: r.dueOn, late: r.status === 'OPEN' && r.dueOn < today(), createdAt: r.createdAt,
    checkedBy: users.get(r.identityCheckedById) ?? null, checkedAt: r.identityCheckedAt, iChecked: r.identityCheckedById === req.user.id, identityNote: r.identityNote, actedBy: users.get(r.actedById) ?? null, actedAt: r.actedAt, closedBy: users.get(r.closedById) ?? null, closedAt: r.closedAt, closeNote: r.closeNote,
  })));
});
privacyRouter.get('/requests/:id/records', async (req, res) => {
  const r = await db.privacyRequest.findUnique({ where: { id: req.params.id } });
  res.json(r?.status === 'OPEN' ? await recordsFor(db, r) : []);
});
privacyRouter.post('/requests/:id/identity', async (req, res) => {
  const d = parse(z.object({ note: text('how you checked who is asking', 500, 5) }), req.body);
  await change((tx) => checkIdentity(tx, req.ctx, req.params.id, d.note));
  ok(res);
});
privacyRouter.post('/requests/:id/copy', async (req, res) => {
  const d = parse(z.object({ records }), req.body);
  res.json({ text: await change((tx) => copyFor(tx, req.ctx, req.params.id, d.records)) });
});
privacyRouter.post('/requests/:id/correct', async (req, res) => {
  const { records: keys, ...d } = parse(z.object({ records, name: optText(120), phone: phone.optional(), email: optEmail, city: optText(80), dob: optDay }), { ...req.body, phone: req.body?.phone || undefined });
  await change((tx) => correct(tx, req.ctx, req.params.id, keys, d));
  ok(res);
});
privacyRouter.post('/requests/:id/withdraw', async (req, res) => {
  const d = parse(z.object({ records }), req.body);
  await change((tx) => withdraw(tx, req.ctx, req.params.id, d.records));
  ok(res);
});
privacyRouter.post('/requests/:id/erase', allow('SUPER_ADMIN'), async (req, res) => {
  const d = parse(z.object({ records }), req.body);
  await eraseAndDiscard((tx) => erase(tx, req.ctx, req.params.id, d.records));
  ok(res);
});
privacyRouter.post('/requests/:id/close', async (req, res) => {
  const d = parse(z.object({ refused: z.boolean().default(false), note: text('what you told the person', 500, 5) }), req.body);
  await change((tx) => closeRequest(tx, req.ctx, req.params.id, d));
  ok(res);
});

privacyRouter.get('/pages', (req, res) => res.json({
  pages: [...Object.entries(pages), ['consent', accepted.CANDIDATE_CONSENT.texts]].map(([slug, langs]) => ({
    slug, title: langs.en.title ?? 'Candidate consent', langs: Object.keys(langs), reviewed: REVIEWED[slug] ?? null, version: { terms: accepted.PARTNER_TERMS.version, consent: accepted.CANDIDATE_CONSENT.version }[slug] ?? null,
  })),
  questions: FOR_THE_LAWYER, missing: missingDetails(),
}));

privacyRouter.get('/acceptances', async (req, res) => {
  const code = String(req.query.code || '').trim().toUpperCase().slice(0, 40);
  res.json(code ? await findAcceptances(db, code) : []);
});
