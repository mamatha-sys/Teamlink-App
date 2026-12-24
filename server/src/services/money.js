// Client invoices, commission and the monthly payment run.
import { policy } from '../config.js';
import { nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { decrypt, encrypt, sha256 } from '../lib/crypto.js';
import { addDays, dayOfMonth, later, today, ymd } from '../lib/dates.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { MAX_PAISE, percentOf, rupees, shareOf, splitShares } from '../lib/money.js';
import { toCsv } from '../lib/csv.js';
import { riskOf, signal } from './fraud.js';

// ---- invoices -----------------------------------------------------------------------
// The fee is always the agreement's percent of the salary at joining. Nobody types it.
export async function raiseInvoice(tx, ctx, applicationId, { invoiceDate }) {
  const app = await tx.application.findUnique({ where: { id: applicationId }, include: { invoice: true, requirement: { include: { client: true } } } });
  if (!app) throw notFound();
  if (app.stage !== 'JOINED') throw conflict('Raise the invoice after the candidate has joined.');
  if (app.replacementForId) throw conflict('This is a free replacement, so there is no new invoice.');
  if (app.invoice) throw conflict(`Invoice ${app.invoice.number} already exists for this joining.`);
  if (invoiceDate < app.joiningDate) throw bad('The invoice date is before the joining date.', 'invoiceDate');
  if (invoiceDate > today()) throw bad('The invoice date is in the future.', 'invoiceDate');
  const { client } = app.requirement;
  const terms = await tx.clientAgreement.findFirst({ where: { clientId: client.id, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  const fee = percentOf(app.offeredCtc, app.feeBp);
  const gst = percentOf(fee, policy.gstPercentBp);
  if (fee + gst > MAX_PAISE) throw bad('The invoice is above the ₹2 crore limit.');
  const year = ymd(invoiceDate).slice(0, 4);
  const inv = await tx.clientInvoice.create({ data: { number: await nextCode(tx, `invoice-${year}`, `RI-${year}`), clientId: client.id, applicationId, fee, gst, total: fee + gst, invoiceDate, dueOn: addDays(invoiceDate, terms.paymentDays), createdById: ctx.user.id } });
  await tx.client.update({ where: { id: client.id }, data: { invoicedBefore: true, lastContactOn: later(client.lastContactOn ?? invoiceDate, invoiceDate) } });
  const claim = await tx.ownershipClaim.findFirst({ where: { subjectType: 'CLIENT', subjectId: client.id, status: 'ACTIVE' } });
  if (claim) await tx.ownershipClaim.update({ where: { id: claim.id }, data: { clockStart: claim.clockStart && claim.clockStart < invoiceDate ? claim.clockStart : invoiceDate, endsAt: later(claim.endsAt, addDays(invoiceDate, policy.clientIdleDays)) } });
  await audit(tx, ctx, 'Client invoice raised', 'ClientInvoice', inv.id, `${inv.number}: ${rupees(inv.total)}`);
  return inv;
}

const add = (rows) => rows.reduce((n, r) => n + r.amount, 0);
const approved = (inv) => add(inv.credits.filter((c) => c.approvedAt));
export const invoiceView = (inv) => {
  const paid = add(inv.payments);
  const credited = approved(inv);
  return { paid, matched: add(inv.payments.filter((p) => p.matchedAt)), credited, due: Math.max(0, inv.total - credited - paid) };
};
const FULL = { payments: { orderBy: [{ receivedOn: 'asc' }, { createdAt: 'asc' }] }, credits: true };
const loadInvoice = async (tx, id) => {
  const inv = await tx.clientInvoice.findUnique({ where: { id }, include: FULL });
  if (!inv) throw notFound();
  return inv;
};

export async function recordPayment(tx, ctx, invoiceId, { received, tds, receivedOn, reference }) {
  const inv = await loadInvoice(tx, invoiceId);
  const { due } = invoiceView(inv);
  const amount = received + tds;
  if (amount > due) throw bad(`Only ${rupees(due)} is still due on this invoice.`, 'received');
  if (receivedOn > today()) throw bad('The date is in the future.', 'receivedOn');
  if (receivedOn < inv.invoiceDate) throw bad('The date is before the invoice.', 'receivedOn');
  if (await tx.clientPayment.findUnique({ where: { reference } })) throw conflict('This bank reference is already recorded.', { field: 'reference' });
  const p = await tx.clientPayment.create({ data: { invoiceId, amount, tds, receivedOn, reference, recordedById: ctx.user.id } });
  await audit(tx, ctx, 'Client payment recorded', 'ClientInvoice', invoiceId, `${inv.number}: ${rupees(received)} and TDS ${rupees(tds)}, ref ${reference}`);
  return p;
}

// Money counts only when a second person finds it on the bank statement.
export async function matchPayment(tx, ctx, paymentId) {
  const p = await tx.clientPayment.findUnique({ where: { id: paymentId }, include: { invoice: true } });
  if (!p) throw notFound();
  if (p.matchedAt) throw conflict('This payment is already matched.');
  if (p.recordedById === ctx.user.id) throw conflict('You recorded this payment, so another person must match it with the bank statement.');
  await tx.clientPayment.update({ where: { id: p.id }, data: { matchedAt: new Date(), matchedById: ctx.user.id } });
  await audit(tx, ctx, 'Client payment matched with the bank statement', 'ClientInvoice', p.invoiceId, `${p.invoice.number}: ref ${p.reference}`);
  await earnFromInvoice(tx, ctx, p.invoiceId);
}

// ---- commission -----------------------------------------------------------------------------
const leftEarly = (a) => a.stage === 'LEFT' && a.leftOn < a.guaranteeEnd;

// One fee pays once: for the person who stayed. After an early exit that is the replacement.
async function payingApplication(tx, id) {
  const a = await tx.application.findUnique({ where: { id }, include: { partner: true, agreement: true, replacedBy: true, requirement: true } });
  if (!leftEarly(a)) return a;
  return a.replacedBy ? payingApplication(tx, a.replacedBy.id) : null;
}

// Writes the commission for every matched payment that does not have it yet.
export async function earnFromInvoice(tx, ctx, invoiceId) {
  const inv = await loadInvoice(tx, invoiceId);
  const app = await payingApplication(tx, inv.applicationId);
  if (!app) return;
  let before = 0;
  for (const p of inv.payments.filter((x) => x.matchedAt)) {
    const net = Math.round((inv.fee * (before + p.amount)) / inv.total) - Math.round((inv.fee * before) / inv.total);
    before += p.amount;
    const isLate = p.receivedOn > addDays(inv.dueOn, policy.latePaymentDays);
    const shares = [
      app.referralBp > 0 && { kind: 'REFERRAL', partnerId: app.partnerId, bp: app.referralBp },
      app.capPartnerId && { kind: 'CAP', partnerId: app.capPartnerId, bp: isLate ? app.capLateBp : app.capBp },
    ].filter((s) => s && s.bp > 0);
    const amounts = splitShares(net, shares.map((s) => s.bp), policy.poolCapBp);
    for (const [i, s] of shares.entries()) {
      const idempotencyKey = `earned:${app.id}:${s.kind}:${p.id}`;
      if (await tx.commissionEntry.findUnique({ where: { idempotencyKey } })) continue;
      const amount = s.kind === 'CAP' ? Math.min(amounts[i], await capRoom(tx, app)) : amounts[i];
      if (amount <= 0) continue;
      await tx.commissionEntry.create({ data: { applicationId: app.id, partnerId: s.partnerId, kind: s.kind, type: 'EARNED', amount, rateBp: s.bp, netFee: net, receivedOn: p.receivedOn, holdUntil: app.guaranteeEnd, idempotencyKey, createdById: ctx.user.id } });
      await audit(tx, ctx, 'Commission earned', 'Application', app.id, `${app.code}: ${rupees(amount)}, ${s.bp / 100}% of ${rupees(net)} collected`);
    }
  }
}

// Level 1 is limited to ₹3 lakh for each client in each partner year.
async function capRoom(tx, app) {
  if (app.agreement.capPlan !== 'STEP' || app.agreement.capLevel !== 1) return Infinity;
  const { _sum } = await tx.commissionEntry.aggregate({ where: { kind: 'CAP', partnerId: app.capPartnerId, application: { capYear: app.capYear, requirement: { clientId: app.requirement.clientId } } }, _sum: { amount: true } });
  return policy.capL1YearLimit - (_sum.amount ?? 0);
}

// ---- credit notes -------------------------------------------------------------------------------
export async function requestCredit(tx, ctx, invoiceId, { amount, reason }) {
  const inv = await loadInvoice(tx, invoiceId);
  const left = inv.total - add(inv.credits);
  if (amount > left) throw bad(`At most ${rupees(left)} can be credited.`, 'amount');
  const c = await tx.creditNote.create({ data: { number: await nextCode(tx, 'credit', 'CN', 4), invoiceId, amount, reason, createdById: ctx.user.id } });
  await audit(tx, ctx, 'Credit note requested', 'ClientInvoice', invoiceId, `${c.number} on ${inv.number}: ${rupees(amount)}, ${reason}`);
  return c;
}

export async function approveCredit(tx, ctx, id) {
  const c = await tx.creditNote.findUnique({ where: { id } });
  if (!c) throw notFound();
  if (c.approvedAt) throw conflict('This credit note is already approved.');
  if (c.createdById === ctx.user.id) throw conflict('You requested this credit note, so another person must approve it.');
  const inv = await loadInvoice(tx, c.invoiceId);
  const { matched, credited } = invoiceView(inv);
  const over = (credits) => Math.max(0, matched - (inv.total - credits));
  const refund = over(credited + c.amount) - over(credited); // money that goes back to the client
  await tx.creditNote.update({ where: { id }, data: { approvedById: ctx.user.id, approvedAt: new Date() } });
  await audit(tx, ctx, 'Credit note approved', 'ClientInvoice', inv.id, `${c.number}: ${rupees(c.amount)}`);
  if (!refund) return; // nothing was collected on this part, so nothing was earned on it
  const app = await payingApplication(tx, inv.applicationId);
  if (!app) return;
  const entries = await tx.commissionEntry.findMany({ where: { applicationId: app.id } });
  for (const kind of ['REFERRAL', 'CAP']) {
    const mine = entries.filter((e) => e.kind === kind);
    if (!mine.length) continue;
    const back = Math.min(add(mine), Math.ceil((add(mine.filter((e) => e.type === 'EARNED')) * refund) / matched));
    if (back <= 0) continue;
    await tx.commissionEntry.create({ data: { applicationId: app.id, partnerId: mine[0].partnerId, kind, type: 'CREDIT', amount: -back, holdUntil: mine[0].holdUntil, idempotencyKey: `credit:${c.id}:${kind}`, note: c.number, createdById: ctx.user.id } });
  }
  await pullFromRuns(tx, ctx, { applicationId: app.id }, `${c.number} on ${inv.number}`);
}

// ---- the state of every line -----------------------------------------------------------------------
export async function trustOf(tx, partner) {
  const paid = await tx.payoutLine.findMany({ where: { active: true, payout: { status: 'PAID', partnerId: partner.id }, entry: { type: 'EARNED' } }, include: { entry: { include: { application: true } } } });
  const clean = new Set(paid.filter((l) => !leftEarly(l.entry.application)).map((l) => l.entry.applicationId)).size;
  const year = partner.verifiedAt && partner.verifiedAt < addDays(new Date(), -365);
  const levels = ['NEW', 'VERIFIED', 'TRUSTED'];
  let at = clean >= 10 && year ? 2 : clean >= 3 ? 1 : 0;
  if (at && await tx.fraudCase.findFirst({ where: { partnerId: partner.id, status: 'CONFIRMED', decidedAt: { gt: addDays(new Date(), -365) } } })) at -= 1;
  return { level: levels[at], holdDays: policy.trustHoldDays[levels[at]], clean };
}

export const payDayFor = (date) => dayOfMonth(date, policy.payoutDay, date.getUTCDate() <= policy.cutoffDay ? 0 : 1);

const ENTRY = {
  partner: true, lines: { where: { active: true }, include: { payout: true } }, application: { include: { candidate: true, requirement: { include: { client: true } } } },
};

// READY, WAITING (with reasons), IN_PAYOUT, PAID, DEDUCT (still to be taken back) or CANCELLED.
// Lines are judged together for each joining and partner, so a correction always meets what it corrects.
export async function describeEntries(tx, where = {}, cutoff = today()) {
  const entries = await tx.commissionEntry.findMany({ where, include: ENTRY, orderBy: { createdAt: 'desc' } });
  const disputes = await tx.dispute.findMany({ where: { status: { in: ['OPEN', 'APPEALED'] }, NOT: { claimId: null } }, include: { claim: true } });
  const disputed = new Set(disputes.map((d) => d.claim.subjectId));
  const trust = new Map();
  for (const e of entries) if (!trust.has(e.partnerId)) trust.set(e.partnerId, await trustOf(tx, e.partner));

  const groups = new Map();
  const out = entries.map((e) => {
    const payout = e.lines[0]?.payout ?? null;
    const row = { ...e, payout, reasons: [], state: payout ? (payout.status === 'PAID' ? 'PAID' : 'IN_PAYOUT') : null };
    if (payout) return row;
    const { application: a } = e;
    row.eligibleOn = e.bucket === 'HELD' ? e.holdUntil : addDays(later(e.holdUntil, e.receivedOn ?? e.holdUntil), trust.get(e.partnerId).holdDays);
    if (e.amount > 0) {
      if (e.holdUntil > cutoff) row.reasons.push('PERIOD');
      else if (!a.guaranteeConfirmedAt) row.reasons.push('CONFIRMATION');
      else if (row.eligibleOn > cutoff) row.reasons.push('HOLD');
      if (a.frozen) row.reasons.push('FROZEN');
      if (disputed.has(a.candidateId) || disputed.has(a.requirement.clientId)) row.reasons.push('DISPUTE');
    }
    const key = `${e.applicationId}:${e.partnerId}:${e.kind}:${e.bucket}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
    return row;
  });
  for (const rows of groups.values()) {
    const set = (list, state) => list.forEach((r) => { r.state = state; });
    const negatives = rows.filter((r) => r.amount < 0);
    const total = add(rows);
    const ready = rows.filter((r) => r.amount < 0 || !r.reasons.length);
    if (negatives.length && total === 0) set(rows, 'CANCELLED');
    else if (total < 0) set(rows, 'DEDUCT');
    else {
      set(rows, 'WAITING');
      if (add(ready) > 0) set(ready, 'READY');
    }
  }
  return out;
}

export async function partnerBlocks(tx, partner, on = new Date()) {
  const reasons = [];
  if (partner.status !== 'ACTIVE') reasons.push('Partner is not active');
  if (await tx.fraudCase.findFirst({ where: { partnerId: partner.id, status: 'OPEN' } })) reasons.push('A fraud case is open');
  const bank = await tx.partnerBankAccount.findFirst({ where: { partnerId: partner.id, status: 'VERIFIED' } });
  if (!bank) reasons.push('No approved bank account');
  else if (bank.usableFrom > later(on, new Date())) reasons.push(`New bank account can be paid from ${ymd(bank.usableFrom)}`);
  return { reasons, bank };
}

// ---- keeping 20% back ---------------------------------------------------------------------------------
export async function holdBack(tx, ctx, applicationId, partnerId, reason) {
  if ((await riskOf(tx, partnerId)).level === 'GREEN') throw conflict('Money can be kept back only from a partner with an amber or red risk score.');
  const rows = (await describeEntries(tx, { applicationId, partnerId, bucket: 'MAIN' })).filter((e) => ['READY', 'WAITING'].includes(e.state));
  const a = await tx.application.findUnique({ where: { id: applicationId } });
  const until = a?.joiningDate && addDays(a.joiningDate, policy.riskHoldDays);
  if (!rows.length || until <= today()) throw conflict('There is nothing left to keep back on this joining.');
  if (await tx.commissionEntry.findFirst({ where: { applicationId, partnerId, type: 'HELD_BACK' } })) throw conflict('Money is already kept back on this joining.');
  for (const kind of new Set(rows.map((r) => r.kind))) {
    const amount = shareOf(add(rows.filter((r) => r.kind === kind)), policy.riskHoldBp);
    const base = { applicationId, partnerId, kind, note: reason, createdById: ctx.user.id };
    await tx.commissionEntry.create({ data: { ...base, type: 'HELD_BACK', amount: -amount, holdUntil: a.guaranteeEnd, idempotencyKey: `held:${applicationId}:${kind}` } });
    await tx.commissionEntry.create({ data: { ...base, type: 'RELEASE', bucket: 'HELD', amount, holdUntil: until, idempotencyKey: `release:${applicationId}:${kind}` } });
    await audit(tx, ctx, 'Commission kept back', 'Application', applicationId, `${rupees(amount)} until ${ymd(until)}: ${reason}`);
  }
}

// ---- the monthly run ---------------------------------------------------------------------------------------
export async function prepareRun(tx, ctx) {
  const now = today();
  if (now.getUTCDate() < policy.cutoffDay) throw conflict(`This month's payments can be prepared from the ${policy.cutoffDay}th.`);
  if (await tx.payoutRun.findFirst({ where: { status: 'PREPARED' } })) throw conflict('A payment run is already waiting for approval.');
  const runOn = dayOfMonth(now, policy.payoutDay);
  const cutoff = dayOfMonth(now, policy.cutoffDay);
  const ready = (await describeEntries(tx, {}, cutoff)).filter((e) => ['READY', 'DEDUCT'].includes(e.state));
  const byPartner = Map.groupBy(ready, (e) => e.partnerId);
  const plans = [];
  const skipped = [];
  for (const entries of byPartner.values()) {
    const { partner } = entries[0];
    const { reasons, bank } = await partnerBlocks(tx, partner, runOn);
    const gross = add(entries);
    if (reasons.length) skipped.push(`${partner.name}: ${reasons.join(', ').toLowerCase()}`);
    else if (gross > 0) plans.push({ partner, bank, entries, gross });
  }
  if (!plans.length) throw conflict(`No commission is ready for the ${ymd(runOn)} payment.${skipped.length ? ` On hold: ${skipped.join('; ')}.` : ''}`);
  const month = ymd(runOn).slice(0, 7);
  const run = await tx.payoutRun.create({ data: { number: await nextCode(tx, `run-${month}`, `RUN-${month}`, 2), runOn, cutoff, preparedById: ctx.user.id } });
  for (const { partner, bank, entries, gross } of plans) {
    const gst = partner.gstRegistered ? percentOf(gross, policy.gstPercentBp) : 0;
    const tds = percentOf(gross, partner.tdsBp); // on the amount before GST
    await tx.payout.create({
      data: { number: await nextCode(tx, `payout-${month}`, `PAY-${month}`, 3), runId: run.id, partnerId: partner.id, bankAccountId: bank.id, gross, gst, tds, net: gross + gst - tds, lines: { create: entries.map((e) => ({ entryId: e.id, amount: e.amount })) } },
    });
  }
  await audit(tx, ctx, 'Payment run prepared', 'PayoutRun', run.id, `${run.number}: ${plans.length} partners`);
  return { run, skipped };
}

const loadRun = async (tx, id) => {
  const run = await tx.payoutRun.findUnique({ where: { id }, include: { payouts: { where: { status: { not: 'CANCELLED' } }, orderBy: { number: 'asc' }, include: { partner: true, bankAccount: true, lines: { where: { active: true } } } } } });
  if (!run) throw notFound();
  return run;
};

async function problems(tx, run, p) {
  const { reasons, bank } = await partnerBlocks(tx, p.partner, run.runOn);
  if (bank && bank.id !== p.bankAccountId) reasons.push('the bank account changed');
  return reasons;
}

// Approval freezes the bank file. What is downloaded later is these exact bytes.
export async function approveRun(tx, ctx, id) {
  const run = await loadRun(tx, id);
  if (run.status !== 'PREPARED') throw conflict(`This run is already ${run.status.toLowerCase()}.`);
  if (run.preparedById === ctx.user.id) throw conflict('You prepared this run, so another person must approve it.');
  const unpaid = run.payouts.filter((p) => p.status !== 'PAID');
  for (const p of unpaid) {
    const why = await problems(tx, run, p);
    if (why.length) throw conflict(`Take ${p.partner.name} out of this run first: ${why.join(', ').toLowerCase()}.`);
  }
  if (!unpaid.length) throw conflict('Nothing is left in this run.');
  const file = toCsv(unpaid.map((p) => ({ Payout: p.number, Beneficiary: p.bankAccount.nameAtBank, Account: `'${decrypt(p.bankAccount.accountEnc)}`, IFSC: p.bankAccount.ifsc, Amount: p.net / 100, Date: ymd(run.runOn) })));
  const fileHash = sha256(file);
  await tx.payout.updateMany({ where: { id: { in: unpaid.map((p) => p.id) } }, data: { status: 'APPROVED' } });
  await tx.payoutRun.update({ where: { id }, data: { status: 'APPROVED', approvedById: ctx.user.id, approvedAt: new Date(), fileEnc: encrypt(file), fileHash } });
  await audit(tx, ctx, 'Payment run approved', 'PayoutRun', id, `${run.number}: ${rupees(unpaid.reduce((n, p) => n + p.net, 0))}, file ${fileHash}`);
}

export async function runFile(tx, ctx, id) {
  const run = await loadRun(tx, id);
  if (!['APPROVED', 'PAID'].includes(run.status)) throw conflict('The bank file is made when the run is approved.');
  const file = decrypt(run.fileEnc);
  if (sha256(file) !== run.fileHash) throw conflict('The bank file no longer matches the approved one. Do not pay it, and tell the Super Admin.');
  await audit(tx, ctx, 'Bank file downloaded', 'PayoutRun', id, `${run.number}: ${run.fileHash}`);
  return { run, file };
}

export async function payPayout(tx, ctx, id, { paidOn, reference }) {
  const p = await tx.payout.findUnique({ where: { id }, include: { partner: true, run: true } });
  if (!p) throw notFound();
  if (p.status !== 'APPROVED') throw conflict(p.status === 'PREPARED' ? 'This run must be approved first.' : `This payout is already ${p.status.toLowerCase()}.`);
  if (p.run.approvedById === ctx.user.id) throw conflict('You approved this run, so another person must record the payment.');
  if (paidOn > today()) throw bad('The date is in the future.', 'paidOn');
  if (paidOn < p.run.runOn) throw bad(`Payments start on ${ymd(p.run.runOn)}.`, 'paidOn');
  if (await tx.payout.findUnique({ where: { reference } })) throw conflict('This bank reference is already used on another payout.', { field: 'reference' });
  const why = await problems(tx, p.run, p);
  if (why.length) throw conflict(`This payment is on hold: ${why.join(', ').toLowerCase()}.`);
  await tx.payout.update({ where: { id }, data: { status: 'PAID', paidById: ctx.user.id, paidOn, reference } });
  await audit(tx, ctx, 'Payout paid', 'Payout', id, `${p.number}: ${rupees(p.net)}, ref ${reference}`);
  if (!await tx.payout.count({ where: { runId: p.runId, status: { in: ['PREPARED', 'APPROVED'] } } })) await tx.payoutRun.update({ where: { id: p.runId }, data: { status: 'PAID' } });
}

// Holds one partner's payment. An approved run has to be approved again, because its file changes.
export async function removePayout(tx, ctx, id, reason) {
  const p = await tx.payout.findUnique({ where: { id }, include: { run: true } });
  if (!p) throw notFound();
  if (!['PREPARED', 'APPROVED'].includes(p.status)) throw conflict(`A ${p.status.toLowerCase()} payout cannot be taken out.`);
  await tx.payout.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason, cancelledAt: new Date() } });
  await tx.payoutLine.updateMany({ where: { payoutId: id }, data: { active: false } });
  await audit(tx, ctx, 'Payout taken out of the run', 'Payout', id, `${p.number}: ${reason}`);
  const left = await tx.payout.findMany({ where: { runId: p.runId, status: { not: 'CANCELLED' } } });
  const open = left.some((x) => x.status !== 'PAID');
  await tx.payout.updateMany({ where: { runId: p.runId, status: 'APPROVED' }, data: { status: 'PREPARED' } });
  await tx.payoutRun.update({ where: { id: p.runId }, data: { status: open ? 'PREPARED' : left.length ? 'PAID' : 'CANCELLED', ...(open ? { approvedById: null, approvedAt: null, fileEnc: null, fileHash: null } : {}) } });
}

async function pullFromRuns(tx, ctx, entry, reason) {
  const lines = await tx.payoutLine.findMany({ where: { active: true, entry, payout: { status: { in: ['PREPARED', 'APPROVED'] } } }, distinct: ['payoutId'] });
  for (const l of lines) await removePayout(tx, ctx, l.payoutId, reason);
}

// ---- leaving --------------------------------------------------------------------------------------------------
// Inside the replacement period nobody earns. After it, only money still kept back is cancelled.
export async function recordLeaving(tx, ctx, applicationId, { leftOn, note }) {
  const app = await tx.application.findUnique({ where: { id: applicationId }, include: { entries: true } });
  if (!app) throw notFound();
  if (app.stage !== 'JOINED') throw conflict('Only someone who joined can be marked as left.');
  if (leftOn < app.joiningDate) throw bad('The leaving date is before the joining date.', 'leftOn');
  if (leftOn > today()) throw bad('The date is in the future.', 'leftOn');
  await tx.application.update({ where: { id: app.id }, data: { stage: 'LEFT', leftOn } });
  await tx.stageEvent.create({ data: { applicationId, from: 'JOINED', to: 'LEFT', note, actorId: ctx.user.id } });
  await audit(tx, ctx, 'Stage: JOINED to LEFT', 'Application', app.id, `${app.code}: left ${ymd(leftOn)}. ${note}`);

  const early = leftOn < app.guaranteeEnd;
  const buckets = early ? ['MAIN', 'HELD'] : leftOn < addDays(app.joiningDate, policy.riskHoldDays) ? ['HELD'] : [];
  await pullFromRuns(tx, ctx, { applicationId, bucket: { in: buckets } }, `${app.code} left`);
  for (const rows of Map.groupBy(app.entries.filter((e) => buckets.includes(e.bucket)), (e) => `${e.kind}:${e.bucket}`).values()) {
    const amount = add(rows);
    if (amount <= 0) continue;
    const { partnerId, kind, bucket, holdUntil } = rows[0];
    await tx.commissionEntry.create({ data: { applicationId, partnerId, kind, bucket, type: 'REVERSAL', amount: -amount, holdUntil, idempotencyKey: `reversal:${applicationId}:${kind}:${bucket}`, note: `Left ${ymd(leftOn)}`, createdById: ctx.user.id } });
    await audit(tx, ctx, 'Commission reversed', 'Application', applicationId, `${app.code}: ${rupees(amount)}`);
  }
  if (!early) return;
  const leavers = (await tx.application.findMany({ where: { partnerId: app.partnerId, stage: 'LEFT' } })).filter(leftEarly).length;
  if (leavers >= policy.earlyLeavesBeforeAlert) await signal(tx, ctx, { code: 'EARLY_LEAVERS', partnerId: app.partnerId, key: applicationId, evidence: `${leavers} people left inside the replacement period` });
}
