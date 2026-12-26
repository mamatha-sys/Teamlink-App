// The freelance recruiter's screening form, and TeamLink's score that decides their share (R-18, FR-21).
import { policy } from '../config.js';
import { audit } from '../lib/audit.js';
import { bad, conflict, notFound } from '../lib/errors.js';

const ANSWERS = ['work', 'skills', 'reason', 'concerns'];
const COMPARE_WITH = 2000; // the latest forms

// Scored 0 (not done), 1 (partly) or 2 (done well).
export const WORK = {
  SCREENING: 'Screened the candidate, and the answers are true',
  DOCUMENTS: 'Collected the documents',
  INTERVIEW: 'Prepared the candidate and got them to the interviews',
  OFFER: 'Helped with the offer and the notice period',
  JOINING: 'Stayed in touch until the joining day',
};
export const isCopy = (form) => form.similarityBp > policy.copiedOverBp;

// ---- how alike two answers are -----------------------------------------------------
// The share of three-letter pieces they have in common, so small edits do not hide a copy.
function pieces(text) {
  const t = ` ${text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;
  const map = new Map();
  for (let i = 0; i + 3 <= t.length; i += 1) map.set(t.slice(i, i + 3), (map.get(t.slice(i, i + 3)) ?? 0) + 1);
  return { map, size: Math.max(0, t.length - 2) };
}
function alike(a, b) {
  let both = 0;
  for (const [k, n] of a.map) both += Math.min(n, b.map.get(k) ?? 0);
  return (2 * both) / (a.size + b.size);
}

// Each answer is compared with the same answer in every earlier form, so a form pieced
// together from several others is found too. Long answers count for more.
export function compareForms(form, earlier) {
  const closest = new Map();
  let same = 0;
  let total = 0;
  for (const key of ANSWERS) {
    const mine = pieces(form[key]);
    let best = 0;
    let from = null;
    for (const e of earlier) {
      const score = alike(mine, pieces(e[key]));
      if (score > best) [best, from] = [score, e];
    }
    same += best * mine.size;
    total += mine.size;
    if (from) closest.set(from, (closest.get(from) ?? 0) + best * mine.size);
  }
  const [top] = [...closest].sort((a, b) => b[1] - a[1]);
  return { similarityBp: total ? Math.round((same / total) * 10_000) : 0, closest: top?.[0] ?? null };
}

export async function sendForm(tx, ctx, partner, applicationId, answers) {
  const app = await tx.application.findFirst({ where: { id: applicationId, partnerId: partner.id }, include: { screening: true, tierScores: true } });
  if (!app) throw notFound();
  if (!canSend(app)) throw conflict('The screening form can no longer be sent for this candidate.');
  // The same candidate sent for a second job rightly has the same answers.
  const earlier = await tx.screeningForm.findMany({ where: { NOT: { partnerId: partner.id, application: { candidateId: app.candidateId } } }, include: { application: { select: { code: true } } }, orderBy: { createdAt: 'desc' }, take: COMPARE_WITH });
  const { similarityBp, closest } = compareForms(answers, earlier);
  const form = await tx.screeningForm.create({ data: { ...answers, applicationId, partnerId: partner.id, similarityBp, similarTo: closest?.application.code } });
  await audit(tx, ctx, isCopy(form) ? 'Screening form sent, looks copied' : 'Screening form sent', 'Application', app.id, `${app.code}: ${Math.round(similarityBp / 100)}% the same as earlier forms${closest ? `, closest ${closest.application.code}` : ''}`);
  return form;
}
// A form or score belongs to the partner who did the work, even if a dispute moved the candidate.
export const formOf = (app) => app.screening.find((f) => f.partnerId === app.partnerId) ?? null;
export const scoreOf = (app) => app.tierScores.find((s) => s.partnerId === app.partnerId) ?? null;
export const canSend = (app) => ['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'].includes(app.stage) && !app.frozen && !formOf(app) && !scoreOf(app);

// ---- the score --------------------------------------------------------------------------
export async function scoreWork(tx, ctx, applicationId, { scores, reason }) {
  const app = await tx.application.findUnique({ where: { id: applicationId }, include: { partner: true, screening: true } });
  if (!app) throw notFound();
  if (app.partner.role !== 'FR') throw bad('Only the work of a freelance recruiter is scored.');
  if (app.stage !== 'SELECTED') throw conflict('Score the work after the candidate is selected and before the joining is recorded.');
  const form = formOf(app);
  const total = Object.keys(WORK).reduce((n, k) => n + scores[k], 0);
  const most = Object.keys(WORK).length * 2;
  const [tier, result] = !form ? ['SOURCING', `Score ${total} of ${most}. No screening form was sent, so this is sourcing.`]
    : isCopy(form) ? ['SOURCING', `Score ${total} of ${most}. The screening form was ${Math.floor(form.similarityBp / 100)}% the same as earlier forms, so this is sourcing.`]
      : total >= policy.fullCycleScore ? ['FULL_CYCLE', `Score ${total} of ${most}. Full cycle needs ${policy.fullCycleScore}.`]
        : ['SOURCING', `Score ${total} of ${most}. Full cycle needs ${policy.fullCycleScore}, so this is sourcing.`];
  const data = { scores, total, tier, result, reason, decidedById: ctx.user.id, decidedAt: new Date() };
  const row = await tx.tierScore.upsert({ where: { applicationId_partnerId: { applicationId, partnerId: app.partnerId } }, create: { applicationId, partnerId: app.partnerId, ...data }, update: data });
  await audit(tx, ctx, `Recruiter's work scored: ${tier === 'FULL_CYCLE' ? 'full cycle' : 'sourcing'}`, 'Application', app.id, `${app.code}: ${result} ${reason}`);
  return row;
}

export async function tierFor(tx, app) {
  const score = await tx.tierScore.findUnique({ where: { applicationId_partnerId: { applicationId: app.id, partnerId: app.partnerId } } });
  if (!score) throw conflict("Score the recruiter's work first. The score decides their share.");
  return score.tier;
}
