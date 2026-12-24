// Checks around partner payments: monthly limits, sampled audits, bank debits, the 45% alert and TDS.
import { randomInt } from 'node:crypto';
import { policy } from '../config.js';
import { audit } from '../lib/audit.js';
import { addDays, later, ymd } from '../lib/dates.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { rupees } from '../lib/money.js';

const add = (rows, key = 'amount') => rows.reduce((n, r) => n + r[key], 0);
const monthOf = (date) => ymd(date).slice(0, 7);

// ---- monthly limit by trust level (section 10.3) ------------------------------------------
async function roomFor(tx, partner, level, runOn) {
  const limit = policy.monthlyLimit[level];
  if (limit == null || await tx.limitWaiver.findFirst({ where: { partnerId: partner.id, month: monthOf(runOn) } })) return Infinity;
  const used = await tx.payout.aggregate({ where: { partnerId: partner.id, status: { not: 'CANCELLED' }, run: { runOn } }, _sum: { gross: true } });
  return limit - (used._sum.gross ?? 0);
}

// Whole joinings only, oldest first. What does not fit stays ready for the next month.
export async function withinLimit(tx, partner, level, entries, runOn) {
  const room = await roomFor(tx, partner, level, runOn);
  if (add(entries) <= room) return { entries, over: 0 };
  const taken = entries.filter((e) => e.state === 'DEDUCT');
  const groups = [...Map.groupBy(entries.filter((e) => e.state !== 'DEDUCT'), (e) => `${e.applicationId}:${e.kind}:${e.bucket}`).values()];
  const first = (rows) => Math.min(...rows.map((r) => r.createdAt.getTime()));
  let over = 0;
  for (const rows of groups.sort((a, b) => first(a) - first(b))) {
    if (add(taken) + add(rows) <= room) taken.push(...rows);
    else over += add(rows);
  }
  return { entries: taken, over };
}

export async function overLimit(tx, ready, trustOf, runOn) {
  const out = [];
  for (const entries of Map.groupBy(ready, (e) => e.partnerId).values()) {
    const { partner } = entries[0];
    const { level } = await trustOf(tx, partner);
    const { over } = await withinLimit(tx, partner, level, entries, runOn);
    if (over) out.push({ partner, level, limit: policy.monthlyLimit[level], ready: add(entries), over });
  }
  return out;
}

export async function waiveLimit(tx, ctx, partnerId, runOn, reason) {
  const p = await tx.partner.findUnique({ where: { id: partnerId } });
  if (!p) throw notFound();
  const month = monthOf(runOn);
  if (await tx.limitWaiver.findFirst({ where: { partnerId, month } })) throw conflict('This partner is already allowed above the limit this month.');
  await tx.limitWaiver.create({ data: { partnerId, month, reason, createdById: ctx.user.id } });
  await audit(tx, ctx, 'Payment above the monthly limit allowed', 'Partner', partnerId, `${p.code}, ${month}: ${reason}`);
}

// ---- payments picked for a full check -------------------------------------------------------
export function pickSample(rows, level) {
  const { percent, min } = policy.auditSample[level];
  const pool = [...rows];
  const size = Math.min(pool.length, Math.max(min, Math.ceil((pool.length * percent) / 100)));
  return Array.from({ length: size }, () => pool.splice(randomInt(pool.length), 1)[0]);
}

export async function sampleForAudit(tx, made) {
  for (const [level, rows] of Map.groupBy(made, (p) => p.level)) {
    await tx.payoutAudit.createMany({ data: pickSample(rows, level).map((p) => ({ payoutId: p.id, level })) });
  }
}

export async function auditProblems(tx, payoutId) {
  const a = await tx.payoutAudit.findUnique({ where: { payoutId } });
  if (a?.ok === false) return ['its check found a problem'];
  return a && a.ok == null && policy.auditBeforeApproval ? ['its check is not done'] : [];
}

export async function recordAudit(tx, ctx, id, { ok, note }) {
  const a = await tx.payoutAudit.findUnique({ where: { id }, include: { payout: { include: { run: true } } } });
  if (!a || a.payout.status === 'CANCELLED') throw notFound();
  if (a.ok != null) throw conflict('This payment was already checked.');
  if (a.payout.run.preparedById === ctx.user.id) throw conflict('You prepared this run, so another person must check it.');
  await tx.payoutAudit.update({ where: { id }, data: { ok, note, checkedById: ctx.user.id, checkedAt: new Date() } });
  await audit(tx, ctx, ok ? 'Payment checked, no problem' : 'Payment checked, problem found', 'Payout', a.payoutId, `${a.payout.number}: ${note}`);
}

// Each sampled payment with everything it rests on.
export async function auditList(tx) {
  const rows = await tx.payoutAudit.findMany({
    where: { payout: { status: { not: 'CANCELLED' } } }, orderBy: { createdAt: 'desc' }, take: 200,
    include: { payout: { include: { run: true, bankAccount: true, partner: { include: { user: true, bankAccounts: true } }, lines: { include: { entry: { include: { application: { include: { candidate: true, submission: { include: { consents: true } }, invoice: { include: { payments: true } }, replacementFor: { include: { invoice: { include: { payments: true } } } } } } } } } } } } },
  });
  return Promise.all(rows.map(async (a) => {
    const { payout: p } = a;
    const changed = p.partner.bankAccounts.filter((b) => b.verifiedAt && b.verifiedAt > addDays(a.createdAt, -30)).length && p.partner.bankAccounts.some((b) => b.status === 'REPLACED' && b.verifiedAt);
    const paidBefore = await tx.payout.count({ where: { partnerId: p.partnerId, status: 'PAID', createdAt: { lt: p.createdAt } } });
    return {
      id: a.id, level: a.level, ok: a.ok, note: a.note, checkedById: a.checkedById, preparedById: p.run.preparedById, run: p.run.number, payout: p.number, status: p.status, gross: p.gross, net: p.net, last4: p.bankAccount.last4,
      partner: { id: p.partner.id, code: p.partner.code, name: p.partner.name, role: p.partner.role },
      // Section 8.2: made-up partners and a bank account changed just before a payment.
      flags: [!paidBefore && 'First payment: phone the partner', changed && 'Bank account changed in the last 30 days', !p.partner.user?.lastLoginAt && 'Partner has never signed in'].filter(Boolean),
      lines: p.lines.map(({ entry: e, amount }) => {
        const app = e.application;
        return {
          application: app.code, candidate: app.candidate.name, amount, consentOn: app.submission?.consents.find((c) => c.status === 'GIVEN')?.respondedAt ?? null, joinedOn: app.joiningDate, joiningProofId: app.joiningProofId, confirmedOn: app.guaranteeConfirmedAt,
          receipts: ((app.invoice ?? app.replacementFor?.invoice)?.payments ?? []).filter((x) => x.matchedAt).map((x) => x.reference),
        };
      }),
    };
  }));
}

// ---- bank debits against the approved file (R-31) -----------------------------------------------
const refKey = (s) => String(s ?? '').replace(/\s/g, '').toUpperCase();

// Worked out on reading, so a payment recorded after the statement was added is still found.
export async function debitChecks(tx) {
  const [debits, payouts] = await Promise.all([
    tx.bankDebit.findMany({ orderBy: { debitedOn: 'desc' } }),
    tx.payout.findMany({ where: { status: 'PAID' }, include: { partner: true, bankAccount: true, run: true }, orderBy: { paidOn: 'desc' } }),
  ]);
  const byId = new Map(payouts.map((p) => [p.id, p]));
  const byRef = new Map(payouts.map((p) => [refKey(p.reference), p]));
  const seen = new Set();
  const rows = debits.map((d) => {
    const p = byId.get(d.payoutId) ?? byRef.get(d.reference) ?? null;
    if (p) seen.add(p.id);
    const problem = !p ? 'No approved payment has this reference'
      : d.amount !== p.net ? `The approved amount is ${rupees(p.net)}`
        : d.last4 !== p.bankAccount.last4 ? `Paid to an account ending ${d.last4}, the approved one ends ${p.bankAccount.last4}`
          : d.createdById === p.paidById ? 'Added by the person who made the payment' : null;
    return { ...d, payout: p, problem };
  });
  return { rows, missing: payouts.filter((p) => !seen.has(p.id)) };
}

export function readDebits(text) {
  return text.split(/\r?\n/).filter((l) => l.trim()).map((line, i) => {
    const cells = (line.includes('\t') ? line.split('\t') : [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1])).map((c) => c.trim().replace(/^"|"$/g, '').trim());
    const [ref, amountText, date, account] = cells;
    const amount = Math.round(Number(String(amountText ?? '').replace(/[₹,\s]/g, '') || NaN) * 100);
    return { line: i + 1, reference: refKey(ref), amount, date, last4: String(account ?? '').replace(/\D/g, '').slice(-4) };
  });
}

export async function addDebits(tx, ctx, rows) {
  const paid = new Map((await tx.payout.findMany({ where: { status: 'PAID' } })).map((p) => [refKey(p.reference), p]));
  let added = 0;
  for (const r of rows) {
    if (paid.get(r.reference)?.paidById === ctx.user.id) throw conflict(`You recorded the payment ${r.reference}, so another person must compare it with the bank.`);
    const old = await tx.bankDebit.findUnique({ where: { reference: r.reference } });
    if (old && (old.amount !== r.amount || old.last4 !== r.last4)) throw conflict(`${r.reference} was already added with a different amount or account.`);
    if (old) continue;
    await tx.bankDebit.create({ data: { reference: r.reference, amount: r.amount, debitedOn: r.debitedOn, last4: r.last4, createdById: ctx.user.id } });
    added += 1;
  }
  await audit(tx, ctx, 'Bank debits added', 'BankDebit', null, `${added} new, ${rupees(add(rows))} in the list`);
  return added;
}

export async function explainDebit(tx, ctx, id, { explanation, payoutId }) {
  const { rows, missing } = await debitChecks(tx);
  const d = rows.find((x) => x.id === id);
  if (!d) throw notFound();
  if (!d.problem || d.explanation) throw conflict('There is nothing to explain here.');
  if (d.createdById === ctx.user.id) throw conflict('You added this debit, so another person must decide.');
  if (payoutId && (d.payout || !missing.some((p) => p.id === payoutId))) throw bad('Choose a payment that is still missing on the statement.', 'payoutId');
  await tx.bankDebit.update({ where: { id }, data: { explanation, payoutId: payoutId ?? null, explainedById: ctx.user.id, explainedAt: new Date() } });
  await audit(tx, ctx, 'Bank debit explained', 'BankDebit', id, `${d.reference}, ${rupees(d.amount)}: ${d.problem}. ${explanation}`);
}

// ---- high commission and slow receipts ----------------------------------------------------------------
// Joinings of the last 90 days where all shares together reach 45% of the fee (CAP-23).
export async function highShares(tx, on) {
  const rows = await tx.application.findMany({ where: { joiningDate: { gt: addDays(on, -90) } }, include: { candidate: true, partner: true, requirement: { include: { client: true } } }, orderBy: { joiningDate: 'desc' } });
  return rows.filter((a) => !(a.stage === 'LEFT' && a.leftOn < a.guaranteeEnd)).map((a) => ({ a, shareBp: Math.min(policy.poolCapBp, (a.referralBp ?? 0) + (a.capBp ?? 0)) })).filter((x) => x.shareBp >= policy.shareAlertBp)
    .map(({ a, shareBp }) => ({ id: a.id, code: a.code, candidate: a.candidate.name, client: a.requirement.client.name, joinedOn: a.joiningDate, referralBp: a.referralBp, capBp: a.capBp ?? 0, shareBp }));
}

export function workingDays(from, to) {
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) if (d.getUTCDay() % 6) n += 1;
  return n;
}
// Money received but recorded late, or recorded and still not matched with the statement (IN-13).
export async function slowReceipts(tx, on) {
  const rows = await tx.clientPayment.findMany({ where: { OR: [{ matchedAt: null }, { createdAt: { gt: addDays(on, -30) } }] }, include: { invoice: { include: { client: true } } }, orderBy: { receivedOn: 'asc' } });
  const dayOf = (at) => new Date(`${ymd(new Date(at.getTime() + 330 * 60_000))}T00:00:00Z`);
  return rows.map((p) => {
    const recorded = dayOf(p.createdAt);
    const late = workingDays(p.receivedOn, recorded);
    const waiting = p.matchedAt ? 0 : workingDays(recorded, on);
    return { id: p.id, invoice: p.invoice.number, client: p.invoice.client.name, amount: p.amount, receivedOn: p.receivedOn, reference: p.reference, late, waiting };
  }).filter((p) => p.late > policy.receiptMatchDays || p.waiting > policy.receiptMatchDays);
}

// ---- TDS (section 12.6, IN-17) --------------------------------------------------------------------------
// Due on the 7th of the next month, and on 30 April for March.
const tdsDue = (month) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, m === 3 ? 30 : 7));
};
export async function tdsMonths(tx, on) {
  const [payouts, challans] = await Promise.all([tx.payout.findMany({ where: { status: 'PAID', tds: { gt: 0 } } }), tx.tdsChallan.findMany({ orderBy: { paidOn: 'asc' } })]);
  const months = [...new Set([...payouts.map((p) => monthOf(p.paidOn)), ...challans.map((c) => c.month)])].sort().reverse();
  return months.map((month) => {
    const mine = challans.filter((c) => c.month === month);
    const [cut, deposited, dueOn] = [add(payouts.filter((p) => monthOf(p.paidOn) === month), 'tds'), add(mine), tdsDue(month)];
    const lastPaid = mine.reduce((d, c) => later(d, c.paidOn), new Date(0));
    return { month, cut, deposited, left: cut - deposited, dueOn, late: cut > deposited ? on > dueOn : lastPaid > dueOn, challans: mine.map((c) => ({ id: c.id, number: c.number, amount: c.amount, paidOn: c.paidOn })) };
  });
}
export async function addChallan(tx, ctx, d) {
  if (await tx.tdsChallan.findUnique({ where: { number: d.number } })) throw conflict('This challan number is already recorded.', { field: 'number' });
  const { left } = (await tdsMonths(tx, d.paidOn)).find((m) => m.month === d.month) ?? { left: 0 };
  if (d.amount > left) throw bad(`Only ${rupees(Math.max(0, left))} of TDS is left to deposit for ${d.month}. Enter the tax without interest.`, 'amount');
  const c = await tx.tdsChallan.create({ data: { ...d, createdById: ctx.user.id } });
  await audit(tx, ctx, 'TDS challan recorded', 'TdsChallan', c.id, `${d.month}: ${rupees(d.amount)}, ${d.number}`);
}

// One line for each payment, for the accountant's quarterly return.
export async function tdsRegister(tx, from, to) {
  const rows = await tx.payout.findMany({ where: { status: 'PAID', paidOn: { gte: from, lt: to } }, include: { partner: true }, orderBy: [{ paidOn: 'asc' }, { number: 'asc' }] });
  return rows.map((p) => ({ p, rateBp: Math.round((p.tds * 10_000) / p.gross), month: monthOf(p.paidOn) }));
}

// ---- family accounts (R-19) --------------------------------------------------------------------------------
export async function linkFamily(tx, ctx, ids, reason) {
  if (new Set(ids).size !== 2) throw bad('Choose two different partners.', 'secondId');
  const pair = await tx.partner.findMany({ where: { id: { in: ids } } });
  if (pair.length !== 2) throw notFound('Partner not found.');
  const [a, b] = pair;
  if (a.familyId && a.familyId === b.familyId) throw conflict('These accounts are already linked.');
  const familyId = a.familyId ?? b.familyId ?? a.id;
  const old = pair.map((p) => p.familyId).filter(Boolean);
  await tx.partner.updateMany({ where: { OR: [{ id: { in: ids } }, { familyId: { in: old } }] }, data: { familyId } });
  await audit(tx, ctx, 'Family accounts linked', 'Partner', a.id, `${a.code} and ${b.code}: ${reason}`);
}
export async function unlinkFamily(tx, ctx, id, reason) {
  const p = await tx.partner.findUnique({ where: { id } });
  if (!p?.familyId) throw notFound();
  await tx.partner.update({ where: { id }, data: { familyId: null } });
  const rest = await tx.partner.findMany({ where: { familyId: p.familyId } });
  if (rest.length === 1) await tx.partner.update({ where: { id: rest[0].id }, data: { familyId: null } });
  await audit(tx, ctx, 'Family account unlinked', 'Partner', id, `${p.code}: ${reason}`);
}

// ---- how many need a look ------------------------------------------------------------------------------------
export async function openChecks(tx, on = new Date()) {
  const [audits, slow, high, debits, tds] = await Promise.all([
    tx.payoutAudit.count({ where: { ok: null, payout: { status: { not: 'CANCELLED' } } } }), slowReceipts(tx, on), highShares(tx, on), debitChecks(tx), tdsMonths(tx, on),
  ]);
  return audits + slow.length + high.length + debits.missing.length + debits.rows.filter((d) => d.problem && !d.explanation).length + tds.filter((m) => m.left > 0 && m.late).length;
}
