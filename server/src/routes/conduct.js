// Problem reports, client connections, the yearly declaration, appeals and rate changes.
// Mounted after the partner and staff routers, which have already checked who is signed in.
import { Router } from 'express';
import { policy } from '../config.js';
import { change, db } from '../db.js';
import { audit } from '../lib/audit.js';
import { addDays, today } from '../lib/dates.js';
import { forbidden, notFound } from '../lib/errors.js';
import { emailKey, phoneKey } from '../lib/normalize.js';
import { bool, day, id, optDay, optEmail, optText, parse, percent, phone, text, yes, z } from '../lib/validate.js';
import { allow } from '../middleware/auth.js';
import { limit } from '../middleware/limits.js';
import { addConnection, answerReport, companyLines, declarationDue, declarationEnds, declare, endConnection, fileReport, REPORT_KINDS, reporterOf } from '../services/conduct.js';
import { appealBy, appealCase, appealDue, BREACHES, decideAppeal, heardOn, nextStep } from '../services/penalties.js';
import { announced, decideRate, noticeDaysFor, proposeStandardRate, ratesOn, STANDARD } from '../services/rates.js';
import { answerBy } from './partner.js';
import { flagPartners } from './staff.js';

const FOUNDER = allow('SUPER_ADMIN');
const FRAUD = allow('SUPER_ADMIN', 'FRAUD_REVIEWER');
const ok = (res, extra = {}) => res.json({ ok: true, ...extra });
const blank = (v) => (v === '' || v === null ? undefined : v);

// ---- public ------------------------------------------------------------------------------
export const conductPublic = Router();
conductPublic.post('/report', limit('report', 5, 60), async (req, res) => {
  const d = parse(z.object({
    kind: z.enum(Object.keys(REPORT_KINDS), { error: 'Choose what happened.' }), about: text('who it is about', 200, 2), text: text('what happened', 3000, 10),
    name: optText(120), phone: z.preprocess(blank, phone.optional()), email: optEmail,
  }), req.body);
  const r = await change((tx) => fileReport(tx, d));
  res.status(201).json({ code: r.code, answerBy: r.dueOn });
});

// ---- partner -------------------------------------------------------------------------------
export const conductPartner = Router();
const companies = z.preprocess((v) => companyLines(v), z.array(z.object({ companyName: z.string(), detail: z.string().optional() })));

conductPartner.get('/conduct', async (req, res) => {
  const p = req.partner;
  const [connections, cases, rates] = await Promise.all([
    db.clientConnection.findMany({ where: { partnerId: p.id, endedOn: null }, orderBy: { createdAt: 'asc' } }),
    db.fraudCase.findMany({ where: { partnerId: p.id, NOT: { step: null } }, orderBy: { decidedAt: 'desc' } }),
    announced(db, p.role),
  ]);
  res.json({
    declaration: { due: declarationDue(p), endsOn: declarationEnds(p) },
    connections: connections.map((c) => ({ id: c.id, companyName: c.companyName, detail: c.detail })),
    decisions: cases.map((c) => ({
      id: c.id, code: c.code, step: c.step, rule: BREACHES[c.breach][0], reason: c.decision, decidedAt: c.decidedAt, suspendedUntil: c.step === 'FORFEIT' && p.status === 'SUSPENDED' ? p.suspendedUntil : null, commissionLost: c.forfeited.length,
      appealBy: !c.appealedAt && appealBy(c) >= today() ? appealBy(c) : null, answerBy: c.appealedAt && !c.appealDecidedAt ? appealDue(c.appealedAt) : null, answer: c.appealAnswer, won: c.status === 'CLEARED',
    })),
    rates,
  });
});
conductPartner.post('/connections', async (req, res) => {
  const d = parse(z.object({ companyName: text('the company', 160), detail: text('who works there', 200, 2) }), req.body);
  await change((tx) => addConnection(tx, req.ctx, req.partner, d));
  res.status(201).json({ ok: true });
});
conductPartner.post('/declaration', async (req, res) => {
  const d = parse(z.object({
    notRelated: yes('You can continue only if you are not a TeamLink employee, a recent employee or a relative of one.'), noMoney: yes('Confirm that you took and gave no money or gifts.'), listed: yes('Confirm that your list is complete.'),
    companies, signedName: text('your full name'),
  }), req.body);
  await change((tx) => declare(tx, req.ctx, req.partner, d));
  ok(res);
});
conductPartner.post('/decisions/:id/appeal', async (req, res) => {
  const { appeal } = parse(z.object({ appeal: text('why the decision is wrong', 2000, 10) }), req.body);
  await change((tx) => appealCase(tx, req.ctx, req.partner, req.params.id, appeal));
  ok(res);
});

// ---- staff ------------------------------------------------------------------------------------
export const conductStaff = Router();

export async function conductQueues() {
  const [reports, appeals, rates, disputes] = await Promise.all([
    db.problemReport.count({ where: { handledAt: null } }), db.fraudCase.count({ where: { status: 'CONFIRMED', NOT: { appealedAt: null }, appealDecidedAt: null } }),
    db.rateChange.count({ where: { status: 'DRAFT' } }), db.dispute.findMany({ where: { status: { in: ['OPEN', 'APPEALED'] } } }),
  ]);
  return { reports, appeals, rates, lateDisputes: disputes.filter((d) => answerBy(d) < today()).length };
}

conductStaff.get('/problem-reports', FRAUD, async (req, res) => {
  const rows = await db.problemReport.findMany({ include: { partner: true, case: true }, orderBy: { createdAt: 'desc' }, take: 500 });
  res.json(rows.map((r) => ({
    id: r.id, code: r.code, kind: REPORT_KINDS[r.kind], about: r.about, partner: r.partner && { code: r.partner.code, name: r.partner.name, role: r.partner.role }, text: r.text, hasContact: !!r.contactEnc, createdAt: r.createdAt,
    dueOn: r.dueOn, late: !r.handledAt && r.dueOn < today(), answer: r.answer, handled: !!r.handledAt, case: r.case?.code ?? null,
  })));
});
conductStaff.post('/problem-reports/:id/contact', FRAUD, async (req, res) => {
  const r = await db.problemReport.findUnique({ where: { id: req.params.id } });
  if (!r) throw notFound();
  await change((tx) => audit(tx, req.ctx, 'Reporter contact viewed', 'ProblemReport', r.id, r.code));
  res.json(reporterOf(r) ?? {});
});
conductStaff.post('/problem-reports/:id/answer', FRAUD, async (req, res) => {
  const d = parse(z.object({ answer: text('what you found and did', 2000, 5), partnerCode: optText(20), openCase: bool.default(false) }), req.body);
  await change((tx) => answerReport(tx, req.ctx, req.params.id, d));
  ok(res);
});

// What the "Confirm fraud" form needs: the step that follows for each rule, and the joinings this partner earned on.
conductStaff.get('/fraud/:id/options', FRAUD, async (req, res) => {
  const c = await db.fraudCase.findUnique({ where: { id: req.params.id }, include: { signals: { include: { submission: true } } } });
  if (!c) throw notFound();
  const entries = await db.commissionEntry.findMany({ where: { partnerId: c.partnerId }, include: { application: { include: { candidate: true, requirement: true } } } });
  const named = c.signals.map((s) => s.submission?.applicationId);
  res.json({
    ...await heardOn(db, c),
    breaches: await Promise.all(Object.entries(BREACHES).map(async ([key, [label]]) => ({ key, label, step: await nextStep(db, c.partnerId, key) }))),
    joinings: [...Map.groupBy(entries, (e) => e.applicationId).values()].map((rows) => ({ id: rows[0].applicationId, code: rows[0].application.code, candidate: rows[0].application.candidate.name, job: rows[0].application.requirement.title, amount: rows.reduce((n, e) => n + e.amount, 0), named: named.includes(rows[0].applicationId) })).filter((a) => a.amount > 0),
  });
});
conductStaff.post('/fraud/:id/appeal', FOUNDER, async (req, res) => {
  const d = parse(z.object({ overturn: z.boolean(), answer: text('the reason for your answer', 2000, 10) }), req.body);
  await change((tx) => decideAppeal(tx, req.ctx, req.params.id, d));
  ok(res);
});

conductStaff.get('/partners/:id/connections', async (req, res) => {
  const rows = await db.clientConnection.findMany({ where: { partnerId: req.params.id }, orderBy: { createdAt: 'asc' } });
  const p = await db.partner.findUnique({ where: { id: req.params.id } });
  if (!p) throw notFound();
  res.json({ declaredAt: p.declaredAt, due: declarationDue(p), rows: rows.map((c) => ({ id: c.id, companyName: c.companyName, detail: c.detail, declared: !c.createdById, endedOn: c.endedOn, endReason: c.endReason, mine: c.createdById === req.user.id })) });
});
conductStaff.post('/partners/:id/connections', FRAUD, async (req, res) => {
  const d = parse(z.object({ clientId: id, detail: text('who works there, and how you know', 200, 3) }), req.body);
  await change(async (tx) => {
    const p = await tx.partner.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound();
    await addConnection(tx, req.ctx, p, d);
  });
  res.status(201).json({ ok: true });
});
conductStaff.post('/connections/:id/end', FRAUD, async (req, res) => {
  const d = parse(z.object({ reason: text('how you know it is over, or wrong', 500, 5) }), req.body);
  await change((tx) => endConnection(tx, req.ctx, req.params.id, d.reason));
  ok(res);
});

// Standard rates, and every change entered for approval.
conductStaff.get('/rates', FOUNDER, async (req, res) => {
  const [rates, rows, users] = await Promise.all([ratesOn(db), db.rateChange.findMany({ orderBy: { createdAt: 'desc' }, take: 200 }), db.user.findMany({ where: { partnerId: null }, select: { id: true, name: true } })]);
  const who = (userId) => users.find((u) => u.id === userId)?.name ?? null;
  res.json({
    standard: Object.entries(STANDARD).map(([key, [label]]) => ({ key, label, bp: rates[key], noticeDays: noticeDaysFor(key), earliest: addDays(today(), noticeDaysFor(key)) })),
    changes: rows.map((c) => ({ id: c.id, label: c.label, oldBp: c.oldBp, newBp: c.newBp, effectiveOn: c.effectiveOn, reason: c.reason, status: c.status, createdBy: who(c.createdById), decidedBy: who(c.decidedById), decidedAt: c.decidedAt, mine: c.createdById === req.user.id })),
  });
});
conductStaff.post('/rates', FOUNDER, async (req, res) => {
  const d = parse(z.object({ key: z.enum(Object.keys(STANDARD), { error: 'Choose the rate.' }), percent: percent('the new percent', 0.01, policy.poolCapBp / 100), effectiveOn: day('the first day of the new rate'), reason: text('why', 500, 5) }), req.body);
  await change((tx) => proposeStandardRate(tx, req.ctx, { key: d.key, newBp: d.percent, effectiveOn: d.effectiveOn, reason: d.reason }));
  res.status(201).json({ ok: true });
});
conductStaff.post('/rates/:id/decide', FOUNDER, async (req, res) => {
  const d = parse(z.object({ approve: z.boolean() }), req.body);
  await change((tx) => decideRate(tx, req.ctx, req.params.id, d.approve));
  ok(res);
});

// People who work or worked at TeamLink without a login here (R-04).
conductStaff.get('/employees', FOUNDER, async (req, res) => {
  res.json((await db.employee.findMany({ orderBy: { createdAt: 'desc' } })).map((e) => ({ id: e.id, name: e.name, phone: e.phoneKey, leftOn: e.leftOn, canJoinFrom: e.leftOn && addDays(e.leftOn, 365) })));
});
conductStaff.post('/employees', FOUNDER, async (req, res) => {
  const d = parse(z.object({ name: text('the name'), phone, email: optEmail, leftOn: optDay }), req.body);
  if (d.leftOn > today()) throw forbidden('Enter the last working day after it has passed.');
  const keys = { phoneKey: phoneKey(d.phone), emailKey: emailKey(d.email) };
  await change(async (tx) => {
    const known = await tx.employee.findFirst({ where: { phoneKey: keys.phoneKey } });
    const e = known ? await tx.employee.update({ where: { id: known.id }, data: { leftOn: d.leftOn ?? null, name: d.name, emailKey: keys.emailKey ?? known.emailKey } })
      : await tx.employee.create({ data: { name: d.name, ...keys, leftOn: d.leftOn, createdById: req.user.id } });
    await audit(tx, req.ctx, 'Employee recorded', 'Employee', e.id, `${d.name}${d.leftOn ? ', has left' : ''}`);
    if (!d.leftOn || d.leftOn > addDays(today(), -365)) await flagPartners(tx, req.ctx, keys, `employee ${d.name}`);
  });
  res.status(201).json({ ok: true });
});
