// What happens after fraud is confirmed (section 10.4), and the one appeal.
import { policy } from '../config.js';
import { audit } from '../lib/audit.js';
import { addDays, addWorkingDays, dayOf, today, ymd } from '../lib/dates.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { rupees } from '../lib/money.js';
import { hideReporter, involved } from './conduct.js';
import { earnFromInvoice, pullFromRuns } from './money.js';
import { endSessions } from './sessions.js';

// [what the partner reads, straight to removal]
export const BREACHES = {
  CANDIDATE_MONEY: ['Took money, a gift or a deposit from a candidate (R-05)', true],
  FAKE_DOCUMENT: ['Sent false documents (R-22)', true],
  FAKE_CONSENT: ['Gave consent in place of the candidate (R-14)', true],
  BRIBE: ['Offered or gave money, a gift or a share to a client, an employee or a candidate (R-35)', true],
  CLIENT_LINK: ['Did not declare a link to a client or to TeamLink (R-04)', false],
  ACCOUNTS: ['Used more than one account, or referred themselves (R-01, R-20)', false],
  FALSE_CLAIM: ['Used the TeamLink name, quoted a fee or promised a job (R-33)', false],
  CIRCUMVENT: ['Took a client, candidate or employee away from TeamLink (R-34)', false],
  OTHER: ['Broke the partner rules', false],
};
const LADDER = ['WARNING', 'FORFEIT', 'REMOVE'];

// Warning, then that commission and 90 days, then removal. Nobody picks the step by hand.
export async function nextStep(tx, partnerId, breach) {
  if (BREACHES[breach]?.[1]) return 'REMOVE';
  const past = await tx.fraudCase.findMany({ where: { partnerId, status: 'CONFIRMED' } });
  const highest = Math.max(-1, ...past.map((c) => (c.step ? LADDER.indexOf(c.step) : 0)));
  return LADDER[Math.min(highest + 1, 2)];
}

// The partner is heard first: they answered, or their time to answer is over.
export async function heardOn(tx, c) {
  const notices = await tx.partnerNotice.findMany({ where: { partnerId: c.partnerId, createdAt: { gte: c.createdAt } }, orderBy: { createdAt: 'desc' } });
  return { asked: notices.length > 0, heard: notices.some((n) => n.repliedAt || n.replyBy < today()), replyBy: notices[0]?.replyBy ?? null };
}

const loadCase = async (tx, ctx, id) => {
  const c = await tx.fraudCase.findUnique({ where: { id }, include: { partner: { include: { user: true } } } });
  if (!c) throw notFound();
  if (await involved(tx, ctx.user, c.partner)) throw forbidden('This case involves you, so another reviewer must decide it.');
  return c;
};

export async function decideCase(tx, ctx, id, { confirmed, decision, breach, forfeit }) {
  const c = await loadCase(tx, ctx, id);
  if (c.status !== 'OPEN') throw conflict('This case was already decided.');
  const base = { decision, decidedById: ctx.user.id, decidedAt: new Date() };
  if (!confirmed) {
    await tx.fraudCase.update({ where: { id }, data: { ...base, status: 'CLEARED' } });
    await audit(tx, ctx, 'Fraud case cleared', 'FraudCase', id, `${c.code}: ${decision}`);
    return null;
  }
  if (!breach) throw bad('Choose the rule that was broken.', 'breach');
  await hideReporter(tx, c.partnerId, decision, 'decision');
  // R-05 says at once for money taken from a candidate. For everything else the partner is heard first.
  const { asked, heard, replyBy } = await heardOn(tx, c);
  if (breach !== 'CANDIDATE_MONEY' && !heard) throw conflict(asked ? `The partner has until ${ymd(replyBy)} to answer. Decide after that, or when they reply.` : 'Ask the partner first. They have 7 days to answer.');
  const step = await nextStep(tx, c.partnerId, breach);
  const apps = await tx.application.findMany({ where: { id: { in: forfeit }, entries: { some: { partnerId: c.partnerId } } } });
  if (apps.length !== new Set(forfeit).size) throw bad('Choose joinings on which this partner earned.', 'forfeit');
  if (step === 'WARNING' && apps.length) throw bad('The first time is a warning only, so no commission is taken.', 'forfeit');
  await tx.fraudCase.update({ where: { id }, data: { ...base, status: 'CONFIRMED', breach, step, forfeited: apps.map((a) => a.id) } });
  await audit(tx, ctx, { WARNING: 'Fraud confirmed, partner warned', FORFEIT: 'Fraud confirmed, partner suspended', REMOVE: 'Fraud confirmed, partner removed' }[step], 'FraudCase', id, `${c.code}: ${BREACHES[breach][0]}. ${decision}`);
  if (step === 'WARNING') return step;
  for (const a of apps) await take(tx, ctx, c, a.id, true);
  if (step === 'FORFEIT') {
    const suspendedUntil = addDays(today(), policy.suspensionDays);
    await tx.partner.update({ where: { id: c.partnerId }, data: { status: 'SUSPENDED', suspendedUntil, statusNote: `Case ${c.code}, until ${ymd(suspendedUntil)}` } });
    return step;
  }
  const rest = await tx.commissionEntry.findMany({ where: { partnerId: c.partnerId, applicationId: { notIn: forfeit } }, distinct: ['applicationId'] });
  for (const e of rest) await take(tx, ctx, c, e.applicationId, false);
  await block(tx, ctx, c);
  await tx.ownershipClaim.updateMany({ where: { partnerId: c.partnerId, status: { in: ['PENDING', 'ACTIVE'] } }, data: { status: 'REVOKED', decisionNote: `Removed: ${c.code}` } });
  await tx.partner.update({ where: { id: c.partnerId }, data: { status: 'REMOVED', suspendedUntil: null, statusNote: `Case ${c.code}` } });
  return step;
}

// Takes one joining's commission. Money already paid is taken back only for the joinings named in the case.
async function take(tx, ctx, c, applicationId, paidToo) {
  const mine = { applicationId, partnerId: c.partnerId };
  await pullFromRuns(tx, ctx, mine, `Case ${c.code}`);
  const entries = await tx.commissionEntry.findMany({ where: mine, include: { application: true, lines: { where: { active: true } } } });
  for (const rows of Map.groupBy(entries, (e) => `${e.kind}:${e.bucket}`).values()) {
    const amount = rows.filter((e) => paidToo || !e.lines.length).reduce((n, e) => n + e.amount, 0);
    if (amount <= 0) continue;
    const { kind, bucket, holdUntil, application } = rows[0];
    await tx.commissionEntry.create({ data: { ...mine, kind, bucket, type: 'FORFEIT', amount: -amount, holdUntil, idempotencyKey: `forfeit:${c.id}:${applicationId}:${kind}:${bucket}`, note: c.code, createdById: ctx.user.id } });
    await audit(tx, ctx, 'Commission forfeited', 'Application', applicationId, `${application.code}: ${rupees(amount)}, ${c.code}`);
  }
}

async function block(tx, ctx, c) {
  const [banks, sessions] = await Promise.all([
    tx.partnerBankAccount.findMany({ where: { partnerId: c.partnerId } }),
    tx.session.findMany({ where: { userId: c.partner.user?.id ?? '', NOT: { deviceId: null } }, distinct: ['deviceId'] }),
  ]);
  // A shared office computer is not the partner's own device.
  const office = new Set((await tx.session.findMany({ where: { deviceId: { in: sessions.map((s) => s.deviceId) }, user: { partnerId: null } } })).map((s) => s.deviceId));
  const keys = [
    ...(c.partner.panHash ? [['PAN', c.partner.panHash]] : []), ...[...new Set(banks.map((b) => b.accountHash))].map((v) => ['BANK', v]), ...sessions.filter((s) => !office.has(s.deviceId)).map((s) => ['DEVICE', s.deviceId]),
  ];
  await tx.blockedKey.createMany({ data: keys.map(([kind, value]) => ({ kind, value, caseId: c.id })) });
  await audit(tx, ctx, 'Added to the blocklist', 'FraudCase', c.id, `${c.partner.code}: ${keys.map(([k]) => k.toLowerCase()).join(', ') || 'nothing on file'}`);
  if (c.partner.user) await endSessions(tx, c.partner.user.id);
}

// ---- the appeal -----------------------------------------------------------------------------------------
export const appealBy = (c) => addDays(dayOf(c.decidedAt), policy.disputeWindowDays);
export const appealDue = (at) => addWorkingDays(dayOf(at), policy.appealWorkingDays);

export async function appealCase(tx, ctx, partner, id, appeal) {
  const c = await tx.fraudCase.findFirst({ where: { id, partnerId: partner.id, status: 'CONFIRMED' } });
  if (!c || c.appealedAt || appealBy(c) < today()) throw notFound('This decision can no longer be appealed.');
  await tx.fraudCase.update({ where: { id }, data: { appeal, appealedAt: new Date() } });
  await audit(tx, ctx, 'Fraud decision appealed', 'FraudCase', id, `${c.code}: ${appeal}`);
}

// Winning puts everything back: the money, the account, the clients and candidates nobody else holds now.
export async function decideAppeal(tx, ctx, id, { overturn, answer }) {
  const c = await loadCase(tx, ctx, id);
  if (!c.appealedAt || c.appealDecidedAt) throw conflict('There is no open appeal on this case.');
  if (c.decidedById === ctx.user.id) throw forbidden('You made the first decision, so another Super Admin must decide the appeal.');
  await hideReporter(tx, c.partnerId, answer, 'answer');
  await tx.fraudCase.update({ where: { id }, data: { appealAnswer: answer, appealById: ctx.user.id, appealDecidedAt: new Date(), ...(overturn ? { status: 'CLEARED' } : {}) } });
  await audit(tx, ctx, overturn ? 'Appeal won, decision cancelled' : 'Appeal rejected', 'FraudCase', id, `${c.code}: ${answer}`);
  if (!overturn || c.step === 'WARNING') return;

  for (const e of await tx.commissionEntry.findMany({ where: { type: 'FORFEIT', idempotencyKey: { startsWith: `forfeit:${c.id}:` } } })) {
    await tx.commissionEntry.create({ data: { applicationId: e.applicationId, partnerId: e.partnerId, kind: e.kind, bucket: e.bucket, type: 'RESTORED', amount: -e.amount, holdUntil: e.holdUntil, idempotencyKey: `restored:${e.id}`, note: c.code, createdById: ctx.user.id } });
    await audit(tx, ctx, 'Commission given back', 'Application', e.applicationId, `${rupees(-e.amount)}, ${c.code}`);
  }
  await tx.blockedKey.updateMany({ where: { caseId: id, liftedAt: null }, data: { liftedAt: new Date() } });
  if (['SUSPENDED', 'REMOVED'].includes(c.partner.status) && c.partner.statusNote?.startsWith(`Case ${c.code}`)) await tx.partner.update({ where: { id: c.partnerId }, data: { status: c.partner.verifiedAt ? 'ACTIVE' : 'PENDING', suspendedUntil: null, statusNote: null } });
  for (const claim of await tx.ownershipClaim.findMany({ where: { partnerId: c.partnerId, status: 'REVOKED', decisionNote: `Removed: ${c.code}`, endsAt: { gt: new Date() } } })) {
    const { subjectType, subjectId } = claim;
    if (await tx.ownershipClaim.findFirst({ where: { subjectType, subjectId, status: { in: ['PENDING', 'ACTIVE'] } } })) continue;
    await tx.ownershipClaim.update({ where: { id: claim.id }, data: { status: claim.decidedAt ? 'ACTIVE' : 'PENDING', decisionNote: `Given back by appeal ${c.code}` } });
  }
  // Client money that arrived in the meantime.
  for (const inv of await tx.clientInvoice.findMany({ where: { application: { OR: [{ partnerId: c.partnerId }, { capPartnerId: c.partnerId }] } } })) await earnFromInvoice(tx, ctx, inv.id);
}

// A suspension from a case ends by itself on its last day.
export async function liftSuspensions(tx) {
  const done = await tx.partner.findMany({ where: { status: 'SUSPENDED', suspendedUntil: { lte: today() } } });
  for (const p of done) {
    await tx.partner.update({ where: { id: p.id }, data: { status: p.verifiedAt ? 'ACTIVE' : 'PENDING', suspendedUntil: null, statusNote: null } });
    await audit(tx, { actorName: 'System' }, 'Suspension ended', 'Partner', p.id, p.code);
  }
}
