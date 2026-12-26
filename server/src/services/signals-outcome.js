// Risk signals that only show over time (V2 section 10.2). The scan can run any number of
// times: a finding is raised again only when the old alert no longer counts in the score.
import { policy } from '../config.js';
import { change, db } from '../db.js';
import { audit } from '../lib/audit.js';
import { addDays, today, yearNumber, ymd } from '../lib/dates.js';
import { conflict, notFound } from '../lib/errors.js';
import { rupees } from '../lib/money.js';
import { signal } from './fraud.js';

export const STAFF_SIGNALS = {
  SAME_HANDLER: ["One employee handles all of a partner's candidates", 20],
  OFF_HOURS: ['Approvals outside working hours', 5],
};

const { scan } = policy;
const windowStart = () => addDays(new Date(), -policy.scoreDays);
const group = (rows, key) => [...Map.groupBy(rows, key)];
const pct = (part, all) => `${Math.round((part / all) * 100)}%`;

// Of the candidates with an answer, how many were selected, against all other partners together.
async function highSelection() {
  const rows = await db.application.findMany({
    where: { createdAt: { gt: windowStart() }, OR: [{ stage: { in: ['SELECTED', 'JOINED', 'LEFT', 'REJECTED'] } }, { events: { some: { to: 'SELECTED' } } }] },
    select: { partnerId: true, stage: true, events: { where: { to: 'SELECTED' }, select: { id: true } } },
  });
  const chosen = (list) => list.filter((a) => a.stage !== 'REJECTED' || a.events.length).length;
  const byPartner = group(rows, (a) => a.partnerId);
  return byPartner.flatMap(([partnerId, mine]) => {
    const others = rows.length - mine.length;
    const { min, minOthers, minOtherPartners, gap } = scan.selection;
    if (mine.length < min || others < minOthers || byPartner.length - 1 < minOtherPartners) return [];
    const [n, rest] = [chosen(mine), chosen(rows) - chosen(mine)];
    return n / mine.length - rest / others < gap ? [] : [{ code: 'HIGH_SELECTION', partnerId, evidence: `${n} of ${mine.length} candidates were selected (${pct(n, mine.length)}). For other partners it is ${pct(rest, others)}` }];
  });
}

async function lateLeavers() {
  const rows = await db.application.findMany({ where: { guaranteeEnd: { gt: windowStart(), lte: today() }, stage: { in: ['JOINED', 'LEFT'] } }, select: { partnerId: true, leftOn: true, guaranteeEnd: true } });
  const { days, min, share } = scan.lateLeavers;
  return group(rows.filter((a) => !a.leftOn || a.leftOn >= a.guaranteeEnd), (a) => a.partnerId).flatMap(([partnerId, stayed]) => {
    const left = stayed.filter((a) => a.leftOn && a.leftOn <= addDays(a.guaranteeEnd, days)).length;
    return left < min || left / stayed.length < share ? [] : [{ code: 'LATE_LEAVERS', partnerId, evidence: `${left} of ${stayed.length} people left within ${days} days after the replacement period ended` }];
  });
}

// Dates that would have paid less a few days later: a recruiter's higher slab, a client
// partner's better year, and client money counted as on time.
async function edgeBunching() {
  const from = windowStart();
  const { days, min, share } = scan.edges;
  const [joinings, payments, claims] = await Promise.all([
    db.application.findMany({ where: { joiningDate: { gt: addDays(from, -policy.slabDays) } }, orderBy: [{ joiningDate: 'asc' }, { createdAt: 'asc' }], include: { requirement: true, agreement: true } }),
    db.clientPayment.findMany({ where: { receivedOn: { gt: from }, invoice: { application: { NOT: { capPartnerId: null } } } }, include: { invoice: { include: { application: true } } } }),
    db.ownershipClaim.findMany({ where: { subjectType: 'CLIENT', NOT: { clockStart: null } } }),
  ]);
  const seen = []; // [partner, which limit, was it close]
  const slab = (n) => policy.slabs.find((s) => n <= s.upTo).addBp;
  for (const [partnerId, mine] of group(joinings, (a) => a.partnerId)) {
    mine.forEach((a, i) => {
      if (a.tier !== 'SOURCING' || a.joiningDate <= from) return;
      const counted = (shift) => mine.slice(0, i).filter((b) => b.joiningDate > addDays(a.joiningDate, shift - policy.slabDays)).length + 1;
      if (slab(counted(0))) seen.push([partnerId, 'joinings with a higher slab', slab(counted(days)) < slab(counted(0))]);
    });
  }
  for (const a of joinings) {
    if (!a.capPartnerId || a.agreement.capPlan !== 'STEP' || a.joiningDate <= from) continue;
    const start = claims.find((c) => c.subjectId === a.requirement.clientId && c.partnerId === a.capPartnerId)?.clockStart;
    if (start) seen.push([a.capPartnerId, 'joinings at a yearly rate', a.capYear < 3 && yearNumber(start, addDays(a.joiningDate, days)) > yearNumber(start, a.joiningDate)]);
  }
  for (const { receivedOn, invoice } of payments) {
    const last = addDays(invoice.dueOn, policy.latePaymentDays);
    if (receivedOn > invoice.dueOn) seen.push([invoice.application.capPartnerId, 'client payments after the due date', receivedOn <= last && receivedOn > addDays(last, -days)]);
  }
  return group(seen, ([partnerId]) => partnerId).flatMap(([partnerId, mine]) => {
    const found = group(mine, ([, what]) => what).flatMap(([what, rows]) => {
      const close = rows.filter(([, , near]) => near).length;
      return close < min || close / rows.length < share ? [] : [`${close} of ${rows.length} ${what} were within ${days} days of losing the better rate`];
    });
    return found.length ? [{ code: 'EDGE_BUNCHING', partnerId, evidence: found.join('; ') }] : [];
  });
}

async function bigFirstPayout() {
  const rows = await db.payout.findMany({ where: { status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'asc' }, distinct: ['partnerId'], include: { partner: true } });
  const { newDays, amount } = scan.firstPayout;
  return rows.filter((p) => p.createdAt > windowStart() && p.gross >= amount && p.createdAt < addDays(p.partner.verifiedAt ?? p.partner.createdAt, newDays))
    .map((p) => ({ code: 'BIG_FIRST_PAYOUT', partnerId: p.partnerId, key: 'first', evidence: `First payment ${p.number} is ${rupees(p.gross)}, and the account was approved on ${ymd(p.partner.verifiedAt ?? p.partner.createdAt)}` }));
}

// An employee is reported only when they do not also handle most of everyone else's candidates.
async function sameHandler() {
  const staff = new Set((await db.user.findMany({ where: { partnerId: null }, select: { id: true } })).map((u) => u.id));
  const apps = await db.application.findMany({ where: { createdAt: { gt: windowStart() } }, select: { partnerId: true, partner: { select: { code: true } }, events: { select: { actorId: true } } } });
  const handled = apps.map((a) => ({ ...a, by: new Set(a.events.map((e) => e.actorId).filter((x) => staff.has(x))) })).filter((a) => a.by.size);
  const { min, minOthers, share, othersShare } = scan.sameHandler;
  return group(handled, (a) => a.partnerId).flatMap(([partnerId, mine]) => {
    const others = handled.filter((a) => a.partnerId !== partnerId);
    if (mine.length < min || others.length < minOthers) return [];
    const alone = (list, userId) => list.filter((a) => a.by.size === 1 && a.by.has(userId)).length;
    return [...staff].filter((u) => alone(mine, u) / mine.length >= share && alone(others, u) / others.length <= othersShare)
      .map((userId) => ({ code: 'SAME_HANDLER', userId, partnerId, evidence: `Handled ${alone(mine, userId)} of ${mine.length} candidates of ${mine[0].partner.code} alone, and ${alone(others, userId)} of ${others.length} for other partners` }));
  });
}

// Audit log actions that release money or give rights.
const APPROVALS = [
  'Payment run approved', 'Credit note approved', 'Client payment matched with the bank statement', 'Client agreement approved', 'Bank account approved', 'Partner active', 'Client lead accepted', 'Fraud case cleared', 'Dispute upheld, ownership moved', 'TDS rate changed', 'Referral share changed for one job',
];
const india = (at) => new Date(at.getTime() + 330 * 60_000);
export function outsideHours(at) {
  const { from, to, closedDays } = scan.workHours;
  const t = india(at);
  return closedDays.includes(t.getUTCDay()) || t.getUTCHours() < from || t.getUTCHours() >= to;
}
async function offHours() {
  const [rows, before] = await Promise.all([
    db.auditLog.findMany({ where: { at: { gt: windowStart() }, action: { in: APPROVALS }, NOT: { actorId: null } }, orderBy: { seq: 'asc' } }),
    db.staffAlert.groupBy({ by: ['userId'], where: { code: 'OFF_HOURS' }, _max: { createdAt: true } }),
  ]);
  const last = new Map(before.map((b) => [b.userId, b._max.createdAt]));
  return group(rows.filter((r) => outsideHours(r.at) && !(r.at <= last.get(r.actorId))), (r) => r.actorId).filter(([, mine]) => mine.length >= scan.workHours.min)
    .map(([userId, mine]) => ({ code: 'OFF_HOURS', userId, key: mine.at(-1).seq, evidence: `${mine.length} approvals outside working hours, India time. Latest: ${mine.slice(-3).map((r) => `${r.action.toLowerCase()} on ${india(r.at).toISOString().slice(0, 16).replace('T', ' at ')}`).join('; ')}` }));
}

// ---- saving -------------------------------------------------------------------------
async function raise(tx, ctx, { code, partnerId, key, evidence }) {
  const partner = await tx.partner.findUnique({ where: { id: partnerId } });
  if (partner.status !== 'ACTIVE') return 0; // already stopped by a person
  if (await tx.fraudSignal.findFirst({ where: { code, partnerId, ...(key ? {} : { createdAt: { gt: windowStart() } }) } })) return 0;
  await signal(tx, ctx, { code, partnerId, key: key ?? ymd(today()), evidence });
  return 1;
}

async function raiseStaff(tx, ctx, { code, userId, partnerId = null, key, evidence }) {
  const dedupeKey = [code, userId, partnerId, key ?? ymd(today())].join(':');
  if (await tx.staffAlert.findFirst({ where: { OR: [{ dedupeKey }, ...(key ? [] : [{ code, userId, partnerId, createdAt: { gt: windowStart() } }])] } })) return;
  const row = await tx.staffAlert.create({ data: { code, points: STAFF_SIGNALS[code][1], userId, partnerId, evidence, dedupeKey, createdAt: new Date() } });
  // Fraud reviewers read the audit log, so it does not say who this is about.
  await audit(tx, { actorName: 'Fraud checks' }, 'Alert for the Super Admin', 'StaffAlert', row.id);
}

// Reads without the write lock, then saves each finding in its own short change.
export async function scanOutcomes(ctx = {}) {
  let partnerAlerts = 0;
  for (const check of [highSelection, lateLeavers, edgeBunching, bigFirstPayout]) {
    for (const f of await check()) partnerAlerts += await change((tx) => raise(tx, ctx, f));
  }
  for (const check of [sameHandler, offHours]) for (const f of await check()) await change((tx) => raiseStaff(tx, ctx, f));
  return partnerAlerts;
}

// ---- alerts about employees ----------------------------------------------------------
export const openStaffAlerts = (user) => ({ reviewedAt: null, NOT: { userId: user.id } });

export async function reviewStaffAlert(tx, ctx, id, note) {
  const a = await tx.staffAlert.findUnique({ where: { id } });
  if (!a || a.userId === ctx.user.id) throw notFound();
  if (a.reviewedAt) throw conflict('This alert was already checked.');
  await tx.staffAlert.update({ where: { id }, data: { reviewNote: note, reviewedById: ctx.user.id, reviewedAt: new Date() } });
  await audit(tx, ctx, 'Alert for the Super Admin checked', 'StaffAlert', id);
}
