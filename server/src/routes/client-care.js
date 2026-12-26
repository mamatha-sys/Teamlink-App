// Staff: company checks, client groups and the client partner's level.
import { Router } from 'express';
import { change, db } from '../db.js';
import { audit } from '../lib/audit.js';
import { later, quarterStart, today, ymd } from '../lib/dates.js';
import { bad, notFound } from '../lib/errors.js';
import { count, day, id, optGstin, parse, text, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { CIN, groupOf, hasGovernment, headOf, inGroup, joinGroup, levelOn, lookalikes, recordKyc, reviewLevel, setGovernment } from '../services/client-groups.js';
import { clientOwner } from '../services/clients.js';

export const clientCareRouter = Router();
clientCareRouter.use(signedIn('staff'));

const FOUNDER = allow('SUPER_ADMIN');
const HIRING = allow('SUPER_ADMIN', 'RECRUITER');
const reason = (label) => text(label, 500, 5);

clientCareRouter.get('/clients/:id/care', HIRING, async (req, res) => {
  const c = await db.client.findUnique({ where: { id: req.params.id }, include: { agreements: { where: { status: 'APPROVED' }, orderBy: { version: 'desc' }, take: 1 } } });
  if (!c) throw notFound();
  const head = headOf(c);
  const claim = await clientOwner(db, c.id);
  const from = quarterStart(today());
  const [group, alike, checker, reviews, joinings, followUps, late] = await Promise.all([
    groupOf(db, c.id), lookalikes(db, c), c.kycById && db.user.findUnique({ where: { id: c.kycById } }), db.capLevelReview.findMany({ where: { clientId: head }, orderBy: { createdAt: 'desc' } }),
    db.application.count({ where: { requirement: { client: inGroup(head) }, joiningDate: { gte: from } } }),
    claim ? db.followUp.count({ where: { partnerId: claim.partnerId, invoice: { client: inGroup(head) }, doneOn: { gte: from } } }) : 0,
    db.clientInvoice.count({ where: { client: inGroup(head), dueOn: { gte: from, lt: today() } } }),
  ]);
  const [agreement] = c.agreements;
  res.json({
    isGovernment: await hasGovernment(db, head),
    kyc: c.kycAt && { gstin: c.gstin, cin: c.cin, directors: c.directors, registeredOn: c.registeredOn, note: c.kycNote, by: checker?.name, at: c.kycAt },
    group: group.filter((x) => x.id !== c.id).map((x) => ({ id: x.id, code: x.code, name: x.name })), alike,
    level: claim && agreement?.capPlan === 'STEP' ? {
      now: await levelOn(db, head, agreement, today()), quarter: { joinings, followUps, invoicesDue: late }, reviews: reviews.map((r) => ({ level: r.level, from: r.fromDate, reason: r.reason })),
    } : null,
  });
});

const dins = z.preprocess((v) => String(v ?? '').split(/[\s,;]+/).filter(Boolean), z.array(z.string().regex(/^\d{8}$/, 'Each DIN has 8 digits. Put a comma between them.')).max(30));
const cin = z.preprocess((v) => String(v ?? '').replace(/\s/g, '').toUpperCase() || undefined, z.string().regex(CIN, 'Enter a correct 21-character CIN.').optional());
clientCareRouter.post('/clients/:id/kyc', HIRING, async (req, res) => {
  const d = parse(z.object({ gstin: optGstin, cin, directors: dins, registeredOn: day('the registration date'), note: reason('what you checked, and how you know the office is real') }), req.body);
  if (!d.gstin) throw bad('Enter the GSTIN.', 'gstin');
  await change((tx) => recordKyc(tx, req.ctx, req.params.id, d));
  res.json({ ok: true });
});
clientCareRouter.post('/clients/:id/group', FOUNDER, async (req, res) => {
  const d = parse(z.object({ withId: id, reason: reason('how you know') }), req.body);
  await change((tx) => joinGroup(tx, req.ctx, req.params.id, d.withId, d.reason));
  res.json({ ok: true });
});
clientCareRouter.post('/clients/:id/government', FOUNDER, async (req, res) => {
  const d = parse(z.object({ isGovernment: z.boolean(), reason: reason('how you know') }), req.body);
  await change((tx) => setGovernment(tx, req.ctx, req.params.id, d.isGovernment, d.reason));
  res.json({ ok: true });
});
clientCareRouter.post('/clients/:id/level', FOUNDER, async (req, res) => {
  const d = parse(z.object({ level: count('the level', 1, 3), reason: reason('what this quarter shows') }), req.body);
  await change((tx) => reviewLevel(tx, req.ctx, req.params.id, d));
  res.json({ ok: true });
});
// Every talk with a client is noted, so nobody can later claim to have introduced it (R-07).
clientCareRouter.post('/clients/:id/contact', HIRING, async (req, res) => {
  const d = parse(z.object({ on: day('the date'), note: reason('who you spoke to, and about what') }), req.body);
  if (d.on > today()) throw bad('The date is in the future.', 'on');
  await change(async (tx) => {
    const c = await tx.client.findUnique({ where: { id: req.params.id } });
    if (!c) throw notFound();
    await tx.client.update({ where: { id: c.id }, data: { lastContactOn: later(c.lastContactOn ?? d.on, d.on) } });
    await audit(tx, req.ctx, 'Client contact noted', 'Client', c.id, `${c.code}, ${ymd(d.on)}: ${d.note}`);
  });
  res.json({ ok: true });
});
