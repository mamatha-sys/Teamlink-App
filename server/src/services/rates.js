// Changes to rates: entered by one Super Admin, approved by another (R-38), and announced before they start (R-37).
import { policy } from '../config.js';
import { audit } from '../lib/audit.js';
import { addDays, dayOf, today, ymd } from '../lib/dates.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { capMaxBp } from './clients.js';
import { currentAgreement } from './referrals.js';

// [label, partner role, the rate in config.js]
export const STANDARD = {
  FR_SOURCING: ['Freelance recruiter, sourcing', 'FR', () => policy.frSourcingBp],
  FR_FULL_CYCLE: ['Freelance recruiter, full cycle', 'FR', () => policy.frFullCycleBp],
  CORPORATE: ['Recruitment company', 'CORP', () => policy.corporateBp],
  ...Object.fromEntries([1, 2, 3].flatMap((level) => [1, 2, 3].map((year) => [
    `CAP_${level}_${year}`, [`Client partner level ${level}, year ${year}${year === 3 ? ' onwards' : ''}`, 'CAP', () => policy.capRates[level][year - 1]],
  ]))),
};
export const noticeDaysFor = (key) => (STANDARD[key][1] === 'FR' ? policy.frRateNoticeDays : policy.rateNoticeDays);

// The standard rates on one day. Nothing is overwritten, so an older day still gives the older rate.
export async function ratesOn(tx, on = today()) {
  const rows = await tx.rateChange.findMany({ where: { subjectId: null, status: 'APPROVED', effectiveOn: { lte: on } }, orderBy: [{ effectiveOn: 'asc' }, { decidedAt: 'asc' }] });
  const rates = Object.fromEntries(Object.entries(STANDARD).map(([key, [, , now]]) => [key, now()]));
  for (const r of rows) rates[r.key] = r.newBp;
  return rates;
}
export const capRatesOn = async (tx, on) => {
  const r = await ratesOn(tx, on);
  return Object.fromEntries([1, 2, 3].map((level) => [level, [1, 2, 3].map((year) => r[`CAP_${level}_${year}`])]));
};

const describe = (c) => `${c.label}: ${c.oldBp / 100}% to ${c.newBp / 100}%${c.effectiveOn ? ` from ${ymd(c.effectiveOn)}` : ''}. ${c.reason}`;

export async function proposeRate(tx, ctx, data) {
  if (data.oldBp === data.newBp) throw bad('This is already the rate.', 'percent');
  if (await tx.rateChange.findFirst({ where: { key: data.key, subjectId: data.subjectId ?? null, status: 'DRAFT' } })) throw conflict('A change to this rate is already waiting for approval.');
  const c = await tx.rateChange.create({ data: { ...data, createdById: ctx.user.id } });
  await audit(tx, ctx, 'Rate change entered', 'RateChange', c.id, describe(c));
  return c;
}

export async function proposeStandardRate(tx, ctx, { key, newBp, effectiveOn, reason }) {
  const [label] = STANDARD[key];
  const first = addDays(today(), noticeDaysFor(key));
  if (effectiveOn < first) throw bad(`Partners need ${noticeDaysFor(key)} days' notice, so the earliest date is ${ymd(first)}.`, 'effectiveOn');
  return proposeRate(tx, ctx, { key, label, oldBp: (await ratesOn(tx, effectiveOn))[key], newBp, effectiveOn, reason });
}

// Checked when it is entered and again when it is approved: the client's agreement can change in between.
export async function checkJobShare(tx, job, shareBp) {
  const a = await currentAgreement(tx, job.clientId);
  if (!a) throw conflict("This job needs the client's approved agreement first.");
  if (shareBp + capMaxBp(a, await capRatesOn(tx, today())) > policy.poolCapBp) throw bad(`Shares can never add up to more than ${policy.poolCapBp / 100}% of the fee.`, 'percent');
  return a;
}

export async function decideRate(tx, ctx, id, approve) {
  const c = await tx.rateChange.findUnique({ where: { id } });
  if (!c) throw notFound();
  if (c.status !== 'DRAFT') throw conflict('This change was already decided.');
  if (approve && c.createdById === ctx.user.id) throw conflict('You entered this change, so another Super Admin must approve it.');
  // Partners see it only from now, so the notice is counted from now.
  if (approve && c.effectiveOn && c.effectiveOn < addDays(today(), noticeDaysFor(c.key))) throw conflict(`Partners need ${noticeDaysFor(c.key)} days' notice. Reject this one and enter it again with a later date.`);
  await tx.rateChange.update({ where: { id }, data: { status: approve ? 'APPROVED' : 'REJECTED', ...(c.createdById === ctx.user.id ? {} : { decidedById: ctx.user.id }), decidedAt: new Date() } });
  if (approve && c.key === 'JOB_SHARE') {
    await checkJobShare(tx, await tx.requirement.findUnique({ where: { id: c.subjectId } }), c.newBp);
    await tx.requirement.update({ where: { id: c.subjectId }, data: { referralShareBp: c.newBp } });
  }
  if (approve && c.key === 'TDS') await tx.partner.update({ where: { id: c.subjectId }, data: { tdsBp: c.newBp } });
  await audit(tx, ctx, approve ? 'Rate change approved' : 'Rate change rejected', 'RateChange', id, describe(c));
}

// What a partner of this role is told: changes that are coming, and the last ones that started.
export async function announced(tx, role) {
  const keys = Object.keys(STANDARD).filter((k) => STANDARD[k][1] === role);
  const rows = await tx.rateChange.findMany({ where: { key: { in: keys }, status: 'APPROVED', effectiveOn: { gt: addDays(today(), -policy.rateNoticeDays) } }, orderBy: { effectiveOn: 'asc' } });
  return rows.map((c) => ({ id: c.id, label: c.label, oldBp: c.oldBp, newBp: c.newBp, effectiveOn: c.effectiveOn, announcedOn: dayOf(c.decidedAt), started: c.effectiveOn <= today() }));
}
