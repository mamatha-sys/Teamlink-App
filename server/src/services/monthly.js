// The founder's 60-minute check before partners are paid on the 10th (section 10.5).
import { randomInt } from 'node:crypto';
import { policy } from '../config.js';
import { audit } from '../lib/audit.js';
import { decrypt, sha256 } from '../lib/crypto.js';
import { addDays, dayOfMonth, today, ymd } from '../lib/dates.js';
import { conflict, notFound } from '../lib/errors.js';
import { staffMatch } from './fraud.js';
import { describeEntries } from './money.js';

export const PARTS = {
  PAYMENTS: 'Client payments and the bank statement', PARTNERS: 'New partners and staff matches', BANKS: 'Bank account changes', CHANGES: 'Changes made by staff',
  EXCEPTIONS: 'Unusual payments', LINES: 'Five random payments, traced back', CREDITS: 'Credit notes and money taken back', FILE: 'Payment file',
};
export const limits = { highShareBp: 4500, largePayout: 50_000_00, concentrationBp: 4000, concentrationDays: 180, concentrationMin: 5, sample: 5, logRows: 300 };

export const thisMonth = () => ymd(today()).slice(0, 7);
const sum = (rows) => rows.reduce((n, r) => n + r.amount, 0);
const partnerRef = (p) => ({ id: p.id, code: p.code, name: p.name, role: p.role });

export async function partsLeft(tx) {
  const done = (await tx.monthlyCheck.findMany({ where: { month: thisMonth() } })).map((c) => c.part);
  return Object.keys(PARTS).filter((p) => !done.includes(p));
}

// For the dashboard: due from the day the run can be prepared, late from the day partners are paid.
export async function checkDue(tx) {
  const now = today();
  const left = await partsLeft(tx);
  if (now.getUTCDate() < policy.cutoffDay || !left.length) return null;
  return { left: left.length, dueOn: dayOfMonth(now, policy.payoutDay), late: now.getUTCDate() >= policy.payoutDay };
}

// What should have been looked at before a run is approved. The file itself is ticked after approval.
export const uncheckedBeforePaying = async (tx) => (await partsLeft(tx)).filter((p) => p !== 'FILE').map((p) => PARTS[p]);

// An approval without the full check is allowed, and leaves a mark.
export async function noteUnfinished(tx, ctx, runId) {
  const left = await uncheckedBeforePaying(tx);
  if (left.length) await audit(tx, ctx, 'Payment run approved before the monthly check was finished', 'PayoutRun', runId, `Not checked: ${left.join(', ')}`);
  return left;
}

// ---- ticking -----------------------------------------------------------------------------
// seenTo is when the list was loaded, so anything that came in later is in next month's list.
export async function tick(tx, ctx, month, part, { note, seenTo }) {
  open(month, part);
  if (seenTo > new Date()) throw conflict('Open the monthly check again, then tick it.');
  if (await tx.monthlyCheck.findUnique({ where: { month_part: { month, part } } })) throw conflict('This part is already ticked.');
  if (part === 'FILE' && await tx.payoutRun.findFirst({ where: { status: 'PREPARED' } })) throw conflict('The payment run is still waiting for approval.');
  const row = await tx.monthlyCheck.create({ data: { month, part, note, seenTo, checkedAt: new Date(), checkedById: ctx.user.id } });
  await audit(tx, ctx, 'Monthly check: part done', 'MonthlyCheck', row.id, `${month}, ${PARTS[part]}${note ? `: ${note}` : ''}`);
}

export async function untick(tx, ctx, month, part) {
  open(month, part);
  const row = await tx.monthlyCheck.findUnique({ where: { month_part: { month, part } } });
  if (!row) throw conflict('This part is not ticked.');
  await tx.monthlyCheck.delete({ where: { id: row.id } });
  await audit(tx, ctx, 'Monthly check: part opened again', 'MonthlyCheck', row.id, `${month}, ${PARTS[part]}`);
}

function open(month, part) {
  if (!Object.hasOwn(PARTS, part)) throw notFound();
  if (month !== thisMonth()) throw conflict("Only this month's check can be changed. It covers everything since the last one.");
}

// ---- the lists ------------------------------------------------------------------------------
async function newPartners(tx, from) {
  const [fresh, all, alerts] = await Promise.all([
    tx.partner.findMany({ where: { OR: [{ createdAt: { gt: from } }, { verifiedAt: { gt: from } }] }, orderBy: { createdAt: 'desc' } }),
    tx.partner.findMany({ where: { status: { not: 'REJECTED' } }, include: { bankAccounts: { where: { status: { not: 'REJECTED' } } } } }),
    tx.fraudSignal.findMany({ where: { code: { in: ['STAFF_ACCOUNT', 'STAFF_CONTACT'] }, createdAt: { gt: from }, NOT: { partnerId: null } }, include: { partner: true }, orderBy: { createdAt: 'desc' } }),
  ]);
  const matches = [];
  for (const p of all) {
    const same = new Set([await staffMatch(tx, { phoneKey: p.phoneKey, email: p.email })]);
    for (const b of p.bankAccounts) same.add(await staffMatch(tx, { accountHash: b.accountHash }));
    for (const who of same) if (who) matches.push({ id: `${p.id}:${who}`, partner: partnerRef(p), status: p.status, who });
  }
  // Alerts include accounts that were refused, so they are not on the partner any more.
  for (const a of alerts) if (!matches.some((m) => m.partner.id === a.partnerId)) matches.push({ id: a.id, partner: partnerRef(a.partner), status: a.partner.status, who: a.evidence });
  return { partners: fresh.map((p) => ({ ...partnerRef(p), status: p.status, createdAt: p.createdAt, panChecked: !!p.panCheckedAt, verifiedAt: p.verifiedAt, verifiedById: p.verifiedById })), matches };
}

// Only changes: a partner's first account is part of checking the new partner.
async function bankChanges(tx, from) {
  const rows = await tx.partnerBankAccount.findMany({ where: { OR: [{ createdAt: { gt: from } }, { verifiedAt: { gt: from } }] }, include: { partner: { include: { bankAccounts: true } } }, orderBy: { createdAt: 'desc' } });
  return rows.filter((b) => b.partner.bankAccounts.some((x) => x.createdAt < b.createdAt)).map((b) => ({
    id: b.id, partner: partnerRef(b.partner), phone: b.partner.phone, last4: b.last4, status: b.status, createdAt: b.createdAt, usableFrom: b.usableFrom, checkedById: b.checkedById, verifiedById: b.verifiedById,
  }));
}

// The first group that fits wins. Words are looked for anywhere in the audit action.
const KINDS = {
  Rates: ['share changed', 'rate change', 'new rate', 'client agreement'],
  Roles: ['staff login', 'role', 'sign-in reset', 'relative declared'],
  Ownership: ['ownership', 'client lead accepted', 'review: different person', 'inactivity notice'],
  Overrides: ['override', 'exception', 'manual', 'fraud case cleared', 'kept back', 'lead extended', 'taken out of the run', 'partner active', 'before the monthly check'],
};
async function staffChanges(tx, from) {
  const words = Object.values(KINDS).flat().map((w) => ({ action: { contains: w, mode: 'insensitive' } }));
  const where = { at: { gt: from }, NOT: [{ actorId: null }, { action: { endsWith: ' opened' } }], OR: words };
  const [total, rows] = await Promise.all([tx.auditLog.count({ where }), tx.auditLog.findMany({ where, orderBy: { seq: 'desc' }, take: limits.logRows })]);
  const kind = (action) => Object.keys(KINDS).find((k) => KINDS[k].some((w) => action.toLowerCase().includes(w)));
  return { total, rows: rows.map((r) => ({ id: r.seq, kind: kind(r.action), at: r.at, by: r.actorName, action: r.action, detail: r.detail })) };
}

const personKey = (a) => `${a.candidate.nameKey}:${ymd(a.candidate.dob)}`;
const paymentOf = (e) => e.idempotencyKey.split(':')[3]; // earned:application:kind:payment

async function exceptions(tx, from) {
  const since = addDays(new Date(), -limits.concentrationDays);
  const [entries, payouts, calls] = await Promise.all([
    tx.commissionEntry.findMany({ include: { partner: true, application: { include: { candidate: true } } }, orderBy: { createdAt: 'asc' } }),
    tx.payout.findMany({ where: { createdAt: { gt: from }, status: { not: 'CANCELLED' }, gross: { gte: limits.largePayout } }, include: { partner: true }, orderBy: { gross: 'desc' } }),
    tx.ownershipClaim.findMany({ where: { subjectType: 'CANDIDATE', decidedAt: { gt: since }, status: 'ACTIVE' }, include: { partner: true } }),
  ]);
  const earned = entries.filter((e) => e.type === 'EARNED');
  const info = (a) => ({ code: a.code, candidate: a.candidate.name });

  const high = [...Map.groupBy(earned.filter((e) => e.createdAt > from), (e) => `${e.applicationId}:${paymentOf(e)}`)]
    .map(([id, rows]) => ({ id, ...info(rows[0].application), partners: rows.map((r) => r.partner.name), amount: sum(rows), netFee: rows[0].netFee, shareBp: Math.round((sum(rows) * 10_000) / rows[0].netFee) }))
    .filter((x) => x.amount * 10_000 > x.netFee * limits.highShareBp);

  // Money counted for two joinings of one person, or twice for one client payment.
  const live = [...Map.groupBy(entries, (e) => e.applicationId).values()].filter((rows) => sum(rows) > 0);
  const twice = (key, why) => [...Map.groupBy(live.flatMap((rows) => [...new Set(rows.map(key))].filter(Boolean).map((k) => ({ k, rows }))), (x) => x.k)]
    .filter(([, list]) => list.length > 1 && list.some(({ rows }) => rows.some((e) => e.createdAt > from)))
    .map(([k, list]) => ({ id: k, why, joinings: list.map(({ rows }) => ({ ...info(rows[0].application), partner: rows[0].partner.name, amount: sum(rows) })) }));
  const duplicates = [...twice((e) => personKey(e.application), 'Same person, two joinings'), ...twice((e) => e.type === 'EARNED' && paymentOf(e), 'One client payment, two joinings')];

  const top = (rows, key, weigh) => {
    const all = rows.reduce((n, r) => n + weigh(r), 0);
    if (rows.length < limits.concentrationMin) return [];
    return [...Map.groupBy(rows, key).values()].map((mine) => ({ first: mine[0], shareBp: Math.round((mine.reduce((n, r) => n + weigh(r), 0) * 10_000) / all) })).filter((x) => x.shareBp > limits.concentrationBp);
  };
  const recent = earned.filter((e) => e.createdAt > since);
  return {
    high, duplicates, large: payouts.map((p) => ({ id: p.id, number: p.number, partner: partnerRef(p.partner), gross: p.gross, status: p.status })),
    onePartner: top(recent, (e) => e.partnerId, (e) => e.amount).map((x) => ({ id: x.first.partnerId, partner: partnerRef(x.first.partner), shareBp: x.shareBp })),
    oneEmployee: [...Map.groupBy(calls, (c) => c.partnerId).values()].flatMap((rows) => top(rows, (c) => c.decidedById, () => 1).map((x) => ({ id: x.first.id, partner: partnerRef(x.first.partner), employeeId: x.first.decidedById, shareBp: x.shareBp, count: rows.length }))),
  };
}

// Chosen once a month and stored in an add-only table, so nobody can ask for a kinder choice.
export async function pickLines(tx, ctx, month) {
  if (await tx.monthlyCheck.findUnique({ where: { month_part: { month, part: 'LINES' } } })) return;
  if (await tx.monthlyCheckLine.count({ where: { month } })) return;
  // Everything paid since the month of the last choice, so a skipped month is not lost.
  const last = await tx.monthlyCheckLine.findFirst({ orderBy: { month: 'desc' } });
  const pool = await tx.payoutLine.findMany({ where: { active: true, amount: { gt: 0 }, monthlyCheck: null, payout: { status: 'PAID', paidOn: { gte: new Date(last ? `${last.month}-01T00:00:00Z` : 0) } } }, select: { id: true } });
  const picked = [];
  while (pool.length && picked.length < limits.sample) picked.push(...pool.splice(randomInt(pool.length), 1));
  if (!picked.length) return;
  await tx.monthlyCheckLine.createMany({ data: picked.map((l, i) => ({ month, slot: i + 1, payoutLineId: l.id })) });
  await audit(tx, ctx, 'Monthly check: random payments chosen', 'MonthlyCheck', null, `${month}: ${picked.map((l) => l.id).join(', ')}`);
}

async function tracedLines(tx, month) {
  const picks = await tx.monthlyCheckLine.findMany({
    where: { month }, orderBy: { slot: 'asc' }, include: { line: { include: { payout: { include: { partner: true } }, entry: { include: { application: { include: { candidate: true, submission: { include: { partner: true, consents: { where: { status: 'GIVEN' } } } } } } } } } } },
  });
  return Promise.all(picks.map(async ({ id, line: { amount, payout, entry } }) => {
    const { application: a } = entry;
    const earned = entry.type === 'EARNED' ? [entry] : await tx.commissionEntry.findMany({ where: { applicationId: a.id, partnerId: entry.partnerId, kind: entry.kind, type: 'EARNED' } });
    const receipts = await tx.clientPayment.findMany({ where: { id: { in: earned.map(paymentOf) }, NOT: { matchedAt: null } } });
    const agreed = a.submission?.consents[0];
    return {
      id, amount, partner: partnerRef(payout.partner), application: a.code, candidate: a.candidate.name, payout: { number: payout.number, paidOn: payout.paidOn, reference: payout.reference },
      consent: agreed ? { at: agreed.respondedAt, partner: a.submission.partner.name } : null, joining: a.joiningProofId ? { on: a.joiningDate, fileId: a.joiningProofId } : null,
      guarantee: a.guaranteeConfirmedAt ? { at: a.guaranteeConfirmedAt, byId: a.guaranteeConfirmedById } : null, receipts: receipts.map((r) => ({ reference: r.reference, receivedOn: r.receivedOn })),
    };
  }));
}

async function takenBack(tx, from) {
  const [credits, entries] = await Promise.all([
    tx.creditNote.findMany({ where: { OR: [{ createdAt: { gt: from } }, { approvedAt: { gt: from } }, { approvedAt: null }] }, include: { invoice: { include: { client: true } } }, orderBy: { createdAt: 'desc' } }), describeEntries(tx),
  ]);
  return {
    credits: credits.map((c) => ({ id: c.id, number: c.number, invoice: c.invoice.number, client: c.invoice.client.name, amount: c.amount, reason: c.reason, createdById: c.createdById, approvedById: c.approvedById })),
    clawbacks: entries.filter((e) => ['REVERSAL', 'CREDIT'].includes(e.type) && (e.createdAt > from || e.state === 'DEDUCT')).map((e) => ({ id: e.id, partner: partnerRef(e.partner), application: e.application.code, candidate: e.application.candidate.name, amount: e.amount, note: e.note, state: e.state })),
  };
}

async function runs(tx, from) {
  const rows = await tx.payoutRun.findMany({ where: { OR: [{ createdAt: { gt: from } }, { approvedAt: { gt: from } }, { status: { in: ['PREPARED', 'APPROVED'] } }] }, include: { payouts: { where: { status: { not: 'CANCELLED' } } } }, orderBy: { createdAt: 'desc' } });
  return rows.map((r) => ({
    id: r.id, number: r.number, status: r.status, runOn: r.runOn, count: r.payouts.length, total: r.payouts.reduce((n, p) => n + p.net, 0), preparedById: r.preparedById, approvedById: r.approvedById, approvedAt: r.approvedAt,
    fileHash: r.fileHash, fileSame: r.fileEnc ? sha256(decrypt(r.fileEnc)) === r.fileHash : null,
  }));
}

const LISTS = {
  PAYMENTS: async (tx) => (await tx.clientPayment.findMany({ where: { matchedAt: null }, include: { invoice: { include: { client: true } } }, orderBy: { receivedOn: 'asc' } }))
    .map((p) => ({ id: p.id, reference: p.reference, received: p.amount - p.tds, receivedOn: p.receivedOn, invoice: p.invoice.number, client: p.invoice.client.name, recordedById: p.recordedById })),
  PARTNERS: newPartners, BANKS: bankChanges, CHANGES: staffChanges, EXCEPTIONS: exceptions, CREDITS: takenBack, FILE: runs,
};

// Each list starts where the last tick of that part ended, so a skipped month leaves no gap.
// The half minute covers a change that was still being saved when the last list was read.
// An older month shows its ticks and its random payments.
export async function monthView(tx, month) {
  const at = new Date();
  const current = month === thisMonth();
  const checks = await tx.monthlyCheck.findMany({ where: { month: { lte: month } }, orderBy: { month: 'desc' } });
  const mine = (part) => checks.find((c) => c.month === month && c.part === part);
  const parts = [];
  for (const [part, title] of Object.entries(PARTS)) {
    const done = mine(part);
    const since = checks.find((c) => c.part === part && c.month < month)?.seenTo ?? null;
    const list = part === 'LINES' ? await tracedLines(tx, month) : current ? await LISTS[part](tx, since ? new Date(since - 30_000) : new Date(0)) : null;
    parts.push({ part, title, since, list, done: done ? { at: done.checkedAt, byId: done.checkedById, note: done.note } : null });
  }
  const users = await tx.user.findMany({ where: { partnerId: null }, select: { id: true, name: true } });
  const months = await tx.monthlyCheck.findMany({ distinct: ['month'], select: { month: true }, orderBy: { month: 'desc' } });
  return {
    month, current, at, dueOn: dayOfMonth(new Date(`${month}-01T00:00:00Z`), policy.payoutDay), months: [...new Set([thisMonth(), ...months.map((m) => m.month)])], parts, limits,
    staff: Object.fromEntries(users.map((u) => [u.id, u.name])),
  };
}
