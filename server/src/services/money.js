// Client invoices, commission and payouts.
import { policy } from '../config.js';
import { nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { addDays, today, ymd } from '../lib/dates.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { MAX_PAISE, percentOf, rupees } from '../lib/money.js';
import { signal } from './fraud.js';

export async function currentRule(tx, role, onDate) {
  return tx.commissionRule.findFirst({ where: { role, status: 'APPROVED', effectiveFrom: { lte: onDate } }, orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }] });
}

export function commissionFor(rule, { ctc, fee }) {
  if (rule.basis === 'FIXED') return rule.fixedAmount;
  return percentOf(rule.basis === 'PERCENT_CTC' ? ctc : fee, rule.percentBp);
}

// The client invoice and the commission it earns are written together.
export async function raiseInvoice(tx, ctx, applicationId, { fee, invoiceDate }) {
  const app = await tx.application.findUnique({ where: { id: applicationId }, include: { invoice: true, partner: true, requirement: { include: { client: true } } } });
  if (!app) throw notFound();
  if (app.stage !== 'JOINED') throw conflict('Raise the invoice after the candidate has joined.');
  if (app.invoice) throw conflict(`Invoice ${app.invoice.number} already exists for this joining.`);
  if (invoiceDate < app.joiningDate) throw bad('The invoice date is before the joining date.', 'invoiceDate');

  const gst = percentOf(fee, policy.gstPercentBp);
  if (fee + gst > MAX_PAISE) throw bad('The invoice is above the ₹2 crore limit.', 'fee');
  const invoice = await tx.clientInvoice.create({
    data: { number: await nextCode(tx, `invoice-${ymd(invoiceDate).slice(0, 4)}`, `RI-${ymd(invoiceDate).slice(0, 4)}`), clientId: app.requirement.clientId, applicationId, fee, gst, total: fee + gst, invoiceDate, createdById: ctx.user.id },
  });

  const owners = [app.partner];
  const clientClaim = await tx.ownershipClaim.findFirst({
    where: { subjectType: 'CLIENT', subjectId: app.requirement.clientId, status: 'ACTIVE', endsAt: { gt: app.joiningDate } }, include: { partner: true },
  });
  if (clientClaim) owners.push(clientClaim.partner);

  for (const partner of owners) {
    const rule = await currentRule(tx, partner.role, app.joiningDate);
    if (!rule) throw conflict(`There is no approved ${partner.role} commission rule for ${ymd(app.joiningDate)}. Approve one first.`);
    const amount = commissionFor(rule, { ctc: app.offeredCtc, fee });
    if (amount <= 0) throw conflict(`The ${partner.role} rule gives no commission for this joining.`);
    await tx.commissionEntry.create({
      data: { applicationId, partnerId: partner.id, ruleId: rule.id, type: 'EARNED', amount, holdUntil: addDays(app.joiningDate, rule.guaranteeDays), idempotencyKey: `earned:${applicationId}:${partner.role}`, createdById: ctx.user.id },
    });
    await audit(tx, ctx, 'Commission earned', 'Application', applicationId, `${partner.code}: ${rupees(amount)} under ${rule.role} rule v${rule.version}`);
  }
  await audit(tx, ctx, 'Client invoice raised', 'ClientInvoice', invoice.id, `${invoice.number}: ${rupees(invoice.total)}`);
  return invoice;
}

const paidSoFar = (invoice) => invoice.payments.reduce((sum, p) => sum + p.amount, 0);
export const invoiceView = (inv) => ({ paid: paidSoFar(inv), due: inv.total - paidSoFar(inv) });

export async function recordPayment(tx, ctx, invoiceId, { amount, receivedOn, reference }) {
  const inv = await tx.clientInvoice.findUnique({ where: { id: invoiceId }, include: { payments: true } });
  if (!inv) throw notFound();
  const due = inv.total - paidSoFar(inv);
  if (amount > due) throw bad(`Only ${rupees(due)} is still due on this invoice.`, 'amount');
  if (receivedOn > today()) throw bad('The date is in the future.', 'receivedOn');
  if (await tx.clientPayment.findUnique({ where: { reference } })) throw conflict('This bank reference is already recorded.', { field: 'reference' });
  await tx.clientPayment.create({ data: { invoiceId, amount, receivedOn, reference, recordedById: ctx.user.id } });
  await audit(tx, ctx, 'Client payment recorded', 'ClientInvoice', invoiceId, `${inv.number}: ${rupees(amount)}, ref ${reference}`);
}

// ---- the state of every commission entry ----------------------------------------
const ENTRY_INCLUDE = {
  application: { include: { candidate: true, invoice: { include: { payments: true } }, requirement: { include: { client: true } } } },
  lines: { where: { active: true }, include: { payout: true } },
  partner: true,
  rule: true,
};

// EARNED:   PAID | IN_PAYOUT | READY | WAITING (with reasons) | CANCELLED
// REVERSAL: DEDUCT (still to be taken back) | IN_PAYOUT | RECOVERED | CANCELLED
export async function describeEntries(tx, where = {}) {
  const entries = await tx.commissionEntry.findMany({ where, include: ENTRY_INCLUDE, orderBy: { createdAt: 'desc' } });
  const reversals = await tx.commissionEntry.findMany({ where: { reversesId: { in: entries.map((e) => e.id) } } });
  const reversed = new Set(reversals.map((r) => r.reversesId));
  const disputed = await disputedSubjects(tx);
  const paidOriginals = new Set((await tx.payoutLine.findMany({
    where: { active: true, payout: { status: 'PAID' }, entryId: { in: entries.map((e) => e.reversesId).filter(Boolean) } },
  })).map((l) => l.entryId));

  return entries.map((e) => {
    const payout = e.lines[0]?.payout;
    let state;
    const reasons = [];
    if (e.type === 'REVERSAL') {
      state = payout ? (payout.status === 'PAID' ? 'RECOVERED' : 'IN_PAYOUT') : paidOriginals.has(e.reversesId) ? 'DEDUCT' : 'CANCELLED';
    } else if (payout?.status === 'PAID') state = 'PAID';
    else if (reversed.has(e.id)) state = 'CANCELLED';
    else {
      const inv = e.application.invoice;
      if (inv.total > paidSoFar(inv)) reasons.push('CLIENT_NOT_PAID');
      if (e.holdUntil > today()) reasons.push('GUARANTEE');
      if (e.application.frozen) reasons.push('FROZEN');
      if (disputed.has(e.application.candidateId) || disputed.has(e.application.requirement.clientId)) reasons.push('DISPUTE');
      state = payout ? 'IN_PAYOUT' : reasons.length ? 'WAITING' : 'READY';
    }
    return { ...e, payout, state, reasons };
  });
}

async function disputedSubjects(tx) {
  const open = await tx.dispute.findMany({ where: { status: 'OPEN', NOT: { claimId: null } }, include: { claim: true } });
  return new Set(open.map((d) => d.claim.subjectId));
}

export async function partnerBlocks(tx, partner) {
  const out = [];
  if (partner.status !== 'ACTIVE') out.push('Partner is not active');
  if (await tx.fraudCase.findFirst({ where: { partnerId: partner.id, status: 'OPEN' } })) out.push('A fraud case is open');
  const bank = await tx.partnerBankAccount.findFirst({ where: { partnerId: partner.id, status: 'VERIFIED' } });
  if (!bank) out.push('No verified bank account');
  else if (bank.usableFrom > new Date()) out.push(`New bank account can be used from ${bank.usableFrom.toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  return { reasons: out, bank };
}

// ---- payouts ------------------------------------------------------------------------
export async function preparePayout(tx, ctx, partnerId) {
  const partner = await tx.partner.findUnique({ where: { id: partnerId } });
  if (!partner) throw notFound();
  const { reasons, bank } = await partnerBlocks(tx, partner);
  if (reasons.length) throw conflict(`Cannot pay this partner yet. ${reasons.join('. ')}.`);
  const entries = (await describeEntries(tx, { partnerId })).filter((e) => ['READY', 'DEDUCT'].includes(e.state));
  const gross = entries.reduce((sum, e) => sum + e.amount, 0);
  if (!entries.length) throw conflict('No commission is ready to pay.');
  if (gross <= 0) throw conflict(`Recoveries of ${rupees(-gross)} are still to be covered by future commission.`);
  const gst = partner.gstRegistered ? percentOf(gross, policy.gstPercentBp) : 0;
  const tds = percentOf(gross, partner.tdsBp); // on the amount before GST
  const year = ymd(today()).slice(0, 4);
  const payout = await tx.payout.create({
    data: {
      number: await nextCode(tx, `payout-${year}`, `PAY-${year}`), partnerId, bankAccountId: bank.id, gross, gst, tds, net: gross + gst - tds, preparedById: ctx.user.id,
      lines: { create: entries.map((e) => ({ entryId: e.id, amount: e.amount })) },
    },
  });
  await audit(tx, ctx, 'Payout prepared', 'Payout', payout.id, `${payout.number}: ${rupees(payout.net)} to ${partner.code}`);
  return payout;
}

// Everything that allowed the payout is checked again at each step.
async function recheck(tx, payout) {
  const { reasons, bank } = await partnerBlocks(tx, payout.partner);
  if (bank && bank.id !== payout.bankAccountId) reasons.push('The bank account changed after this payout was prepared; cancel it and prepare a new one');
  const entries = await describeEntries(tx, { id: { in: payout.lines.map((l) => l.entryId) } });
  for (const e of entries) {
    if (e.type === 'EARNED' && (e.state !== 'IN_PAYOUT' || e.reasons.length)) reasons.push(`${e.application.code} is no longer payable`);
  }
  if (reasons.length) throw conflict(`This payout is on hold. ${reasons.join('. ')}.`);
}

const loadPayout = async (tx, id) => {
  const p = await tx.payout.findUnique({ where: { id }, include: { partner: true, lines: { where: { active: true } } } });
  if (!p) throw notFound();
  return p;
};

export async function approvePayout(tx, ctx, id) {
  const p = await loadPayout(tx, id);
  if (p.status !== 'PREPARED') throw conflict(`This payout is already ${p.status.toLowerCase()}.`);
  if (p.preparedById === ctx.user.id) throw conflict('You prepared this payout, so another person must approve it.');
  await recheck(tx, p);
  await tx.payout.update({ where: { id }, data: { status: 'APPROVED', approvedById: ctx.user.id, approvedAt: new Date() } });
  await audit(tx, ctx, 'Payout approved', 'Payout', id, `${p.number}: ${rupees(p.net)}`);
}

export async function payPayout(tx, ctx, id, { paidOn, reference }) {
  const p = await loadPayout(tx, id);
  if (p.status !== 'APPROVED') throw conflict(p.status === 'PREPARED' ? 'This payout must be approved first.' : `This payout is already ${p.status.toLowerCase()}.`);
  if ([p.preparedById, p.approvedById].includes(ctx.user.id)) throw conflict('You prepared or approved this payout, so a third person must pay it.');
  if (paidOn > today()) throw bad('The date is in the future.', 'paidOn');
  if (paidOn < new Date(`${ymd(p.approvedAt)}T00:00:00Z`)) throw bad('The date is before the payout was approved.', 'paidOn');
  if (await tx.payout.findUnique({ where: { reference } })) throw conflict('This bank reference is already used on another payout.', { field: 'reference' });
  await recheck(tx, p);
  await tx.payout.update({ where: { id }, data: { status: 'PAID', paidById: ctx.user.id, paidOn, reference } });
  await audit(tx, ctx, 'Payout paid', 'Payout', id, `${p.number}: ${rupees(p.net)}, ref ${reference}`);
}

export async function cancelPayout(tx, ctx, id, reason) {
  const p = await loadPayout(tx, id);
  if (!['PREPARED', 'APPROVED'].includes(p.status)) throw conflict(`A ${p.status.toLowerCase()} payout cannot be cancelled.`);
  await tx.payout.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason, cancelledAt: new Date() } });
  await tx.payoutLine.updateMany({ where: { payoutId: id }, data: { active: false } });
  await audit(tx, ctx, 'Payout cancelled', 'Payout', id, `${p.number}: ${reason}`);
}

export async function cancelPayoutsHolding(tx, ctx, entryIds, reason) {
  const lines = await tx.payoutLine.findMany({ where: { active: true, entryId: { in: entryIds }, payout: { status: { in: ['PREPARED', 'APPROVED'] } } }, distinct: ['payoutId'] });
  for (const l of lines) await cancelPayout(tx, ctx, l.payoutId, reason);
}

// ---- leaving --------------------------------------------------------------------------
export async function recordLeaving(tx, ctx, applicationId, { leftOn, note }) {
  const app = await tx.application.findUnique({ where: { id: applicationId }, include: { entries: { include: { partner: true } } } });
  if (!app) throw notFound();
  if (app.stage !== 'JOINED') throw conflict('Only someone who joined can be marked as left.');
  if (leftOn < app.joiningDate) throw bad('The leaving date is before the joining date.', 'leftOn');
  if (leftOn > today()) throw bad('The date is in the future.', 'leftOn');
  await tx.application.update({ where: { id: app.id }, data: { stage: 'LEFT', leftOn } });
  await tx.stageEvent.create({ data: { applicationId, from: 'JOINED', to: 'LEFT', note, actorId: ctx.user.id } });
  await audit(tx, ctx, 'Stage: JOINED to LEFT', 'Application', app.id, `${app.code}: left ${ymd(leftOn)}. ${note}`);

  const early = app.entries.filter((e) => e.type === 'EARNED' && leftOn < e.holdUntil);
  await cancelPayoutsHolding(tx, ctx, early.map((e) => e.id), `${app.code} left inside the guarantee`);
  for (const e of early) {
    await tx.commissionEntry.create({
      data: { applicationId, partnerId: e.partnerId, ruleId: e.ruleId, type: 'REVERSAL', amount: -e.amount, holdUntil: e.holdUntil, idempotencyKey: `reversal:${e.id}`, reversesId: e.id, note: `Left ${ymd(leftOn)}`, createdById: ctx.user.id },
    });
    await audit(tx, ctx, 'Commission reversed', 'Application', applicationId, `${e.partner.code}: ${rupees(e.amount)}`);
    const leavers = await tx.commissionEntry.count({ where: { partnerId: e.partnerId, type: 'REVERSAL' } });
    if (leavers >= policy.earlyLeavesBeforeAlert) {
      await signal(tx, ctx, { code: 'EARLY_LEAVERS', severity: 'MEDIUM', partnerId: e.partnerId, applicationId, key: applicationId, evidence: `${leavers} people left inside the guarantee` });
    }
  }
}
