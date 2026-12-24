// The screening form (partner side), and the checks and score (staff side).
import { Router } from 'express';
import { policy } from '../config.js';
import { change, db } from '../db.js';
import { today } from '../lib/dates.js';
import { bad, notFound } from '../lib/errors.js';
import { count, day, money, optMoney, optText, parse, text, z } from '../lib/validate.js';
import { activePartner, allow, signedIn } from '../middleware/auth.js';
import { CHECKS, checksView, recordCheck } from '../services/checks.js';
import { canSend, formOf, isCopy, scoreOf, scoreWork, sendForm, WORK } from '../services/screening.js';

// ---- partner ---------------------------------------------------------------------------
export const partnerScreeningRouter = Router();
partnerScreeningRouter.use(signedIn('partner'), activePartner('FR'));

partnerScreeningRouter.get('/', async (req, res) => {
  const rows = await db.application.findMany({ where: { partnerId: req.partner.id }, include: { candidate: true, requirement: true, screening: true, tierScores: true }, orderBy: { createdAt: 'desc' }, take: 500 });
  res.json({
    sourcingBp: policy.frSourcingBp, fullCycleBp: policy.frFullCycleBp, needs: policy.fullCycleScore, parts: Object.values(WORK),
    rows: rows.map((a) => {
      const form = formOf(a);
      const score = scoreOf(a);
      return {
        id: a.id, name: a.candidate.name, job: a.requirement.title, stage: a.stage, canSend: canSend(a), form: form && { sentAt: form.createdAt, copied: isCopy(form), percent: Math.floor(form.similarityBp / 100) },
        score: score && { tier: score.tier, result: score.result, reason: score.reason, at: score.decidedAt },
      };
    }),
  });
});

const formBody = z.object({
  spokeOn: day('the day you spoke to them'), work: text('their past work that fits this job, in a sentence or two', 1500, 40), skills: text('the skills you checked and how, in a sentence or two', 1500, 40),
  reason: text('why they want this job, in a sentence', 1000, 20), concerns: text('what could stop them from joining, in a sentence', 1000, 20),
  currentCtc: optMoney('their present yearly CTC'), expectedCtc: money('the yearly CTC they expect'), noticeDays: count('the notice period in days', 0, 365),
});
partnerScreeningRouter.post('/:id', async (req, res) => {
  const d = parse(formBody, req.body);
  if (d.spokeOn > today()) throw bad('This day is in the future.', 'spokeOn');
  const form = await change((tx) => sendForm(tx, req.ctx, req.partner, req.params.id, d));
  res.status(201).json({ message: isCopy(form) ? 'Sent. It is almost the same as an earlier form, so the sourcing share applies.' : 'Sent. TeamLink will score your work before the joining day.' });
});

// ---- staff --------------------------------------------------------------------------------
export const staffScreeningRouter = Router();
staffScreeningRouter.use(signedIn('staff'));
const HIRING = allow('SUPER_ADMIN', 'RECRUITER');

staffScreeningRouter.get('/:id', async (req, res) => {
  const a = await db.application.findUnique({ where: { id: req.params.id }, include: { candidate: true, requirement: true, partner: true, checks: true, screening: true, tierScores: true } });
  if (!a) throw notFound();
  const score = scoreOf(a);
  const users = await db.user.findMany({ where: { id: { in: [...a.checks.map((c) => c.checkedById), score?.decidedById].filter(Boolean) } }, select: { id: true, name: true } });
  const by = (id) => users.find((u) => u.id === id)?.name ?? null;
  const form = formOf(a);
  res.json({
    checks: checksView(a).map((c) => ({ ...c, done: c.done && { result: c.done.result, how: CHECKS[c.kind].how[c.done.how] ?? null, reference: c.done.reference, note: c.done.note, by: by(c.done.checkedById), at: c.done.checkedAt } })),
    work: a.partner.role === 'FR' ? {
      parts: Object.entries(WORK), needs: policy.fullCycleScore,
      form: form && { spokeOn: form.spokeOn, work: form.work, skills: form.skills, reason: form.reason, concerns: form.concerns, currentCtc: form.currentCtc, expectedCtc: form.expectedCtc, noticeDays: form.noticeDays, percent: Math.floor(form.similarityBp / 100), similarTo: form.similarTo, copied: isCopy(form), sentAt: form.createdAt },
      score: score && { scores: score.scores, tier: score.tier, result: score.result, reason: score.reason, by: by(score.decidedById), at: score.decidedAt },
    } : null,
  });
});

const checkBody = z.object({
  kind: z.enum(Object.keys(CHECKS)), result: z.enum(['PASSED', 'FAILED', 'NOT_NEEDED'], { error: 'Choose the result.' }), how: optText(20), reference: optText(160), note: text('what you saw', 500, 5),
});
staffScreeningRouter.post('/:id/checks', HIRING, async (req, res) => {
  const d = parse(checkBody, req.body);
  await change((tx) => recordCheck(tx, req.ctx, req.params.id, d));
  res.json({ ok: true });
});

const scoreBody = z.object({
  ...Object.fromEntries(Object.keys(WORK).map((k) => [k, z.preprocess((v) => (v === '' || v == null ? undefined : Number(v)), z.literal([0, 1, 2], { error: 'Choose a score.' }))])),
  reason: text('the reason, for the partner to read', 500, 10),
});
staffScreeningRouter.post('/:id/score', HIRING, async (req, res) => {
  const { reason, ...scores } = parse(scoreBody, req.body);
  const row = await change((tx) => scoreWork(tx, req.ctx, req.params.id, { scores, reason }));
  res.json({ tier: row.tier, result: row.result });
});
