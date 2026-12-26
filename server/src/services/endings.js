// Ending a partner's agreement, and the nominee who is paid after a death (R-13).
import { audit } from '../lib/audit.js';
import { encrypt, lookupHash } from '../lib/crypto.js';
import { today, ymd } from '../lib/dates.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { phoneKey } from '../lib/normalize.js';
import { capTerms } from './clients.js';
import { bankProblem, notify } from './fraud.js';
import { endSessions } from './sessions.js';
import { tailEnd } from './tail.js';

const KIND = { NO_CAUSE: 'ended by TeamLink without cause', CAUSE: 'ended by TeamLink for a cause', PARTNER_LEFT: 'ended by the partner', DEATH: 'the partner died' };

export async function saveNominee(tx, ctx, partner, { name, relation, phone }) {
  if (phoneKey(phone) === partner.phoneKey) throw bad("Enter the nominee's own number, not yours.", 'phone');
  if (await tx.partnerEnding.findFirst({ where: { partnerId: partner.id, status: { not: 'REJECTED' } } })) throw conflict('The nominee cannot be changed now. Contact TeamLink.');
  await tx.partner.update({ where: { id: partner.id }, data: { nomineeName: name, nomineeRelation: relation, nomineePhone: phone, nomineeOn: today() } });
  await audit(tx, ctx, 'Nominee saved', 'Partner', partner.id, `${partner.code}: ${name}, ${relation}, ${phone}`);
}

export async function requestEnding(tx, ctx, partnerId, { kind, reason, diedOn }) {
  const p = await tx.partner.findUnique({ where: { id: partnerId } });
  if (!p) throw notFound();
  if (p.status !== 'ACTIVE') throw conflict(p.status === 'SUSPENDED' ? 'Make the partner active again first. Money they already earned can be paid after the agreement ends.' : 'Only an active partner can be ended.');
  if (kind !== 'DEATH' && p.role !== 'CAP') throw conflict('This is for client partners. Suspend this partner instead.');
  if (await tx.partnerEnding.findFirst({ where: { partnerId, status: { not: 'REJECTED' } } })) throw conflict('This is already waiting for approval.');
  if (kind === 'DEATH') {
    if (!diedOn) throw bad('Pick the date of death.', 'diedOn');
    if (diedOn > today()) throw bad('The date is in the future.', 'diedOn');
    if (ymd(diedOn) < ymd(p.createdAt)) throw bad('This is before the partner registered.', 'diedOn');
  }
  const e = await tx.partnerEnding.create({ data: { partnerId, kind, reason, endedOn: kind === 'DEATH' ? diedOn : null, requestedById: ctx.user.id } });
  await audit(tx, ctx, 'End of agreement requested', 'Partner', partnerId, `${p.code}, ${KIND[kind]}: ${reason}`);
  return e;
}

export async function decideEnding(tx, ctx, id, { approve, note }) {
  const e = await tx.partnerEnding.findUnique({ where: { id }, include: { partner: true } });
  if (!e) throw notFound();
  if (e.status !== 'DRAFT') throw conflict('This was already decided.');
  if (e.requestedById === ctx.user.id) throw conflict('You asked for this, so another Super Admin must decide.');
  const p = e.partner;
  if (approve && p.status !== 'ACTIVE') throw conflict('This partner is no longer active. Refuse this, or make them active first.');
  const endedOn = approve && e.kind !== 'DEATH' ? today() : e.endedOn;
  await tx.partnerEnding.update({ where: { id }, data: { status: approve ? 'APPROVED' : 'REJECTED', endedOn, decidedById: ctx.user.id, decidedAt: new Date() } });
  await audit(tx, ctx, approve ? 'End of agreement approved' : 'End of agreement refused', 'Partner', p.id, `${p.code}, ${KIND[e.kind]}${approve ? ` on ${ymd(endedOn)}` : ''}: ${note}`);
  if (!approve) return;

  await tx.partner.update({ where: { id: p.id }, data: { status: 'ENDED', statusNote: e.reason } });
  await tx.clientLead.updateMany({ where: { partnerId: p.id, status: { in: ['SUBMITTED', 'ACCEPTED'] } }, data: { status: 'EXPIRED', closedAt: new Date() } });
  await endClaims(tx, ctx, p, e.kind, endedOn);
  if (e.kind === 'DEATH') {
    await tx.partnerBankAccount.updateMany({ where: { partnerId: p.id, status: { in: ['PENDING', 'CHECKED'] } }, data: { status: 'REPLACED' } });
    const user = await tx.user.findUnique({ where: { partnerId: p.id } });
    if (user) {
      await tx.user.update({ where: { id: user.id }, data: { status: 'DISABLED', disabledAt: new Date() } });
      await endSessions(tx, user.id);
    }
  } else {
    await notify(tx, ctx, p.id, `Your agreement with TeamLink ended on ${ymd(endedOn)}: ${e.reason}. Your Earnings page shows the commission that is still to be paid.`);
  }
}

// Ownership is not transferred. The claim keeps the dates that later joinings are checked against.
async function endClaims(tx, ctx, partner, kind, endedOn) {
  for (const c of await tx.ownershipClaim.findMany({ where: { partnerId: partner.id, subjectType: 'CLIENT', status: 'ACTIVE' } })) {
    const terms = await tx.clientAgreement.findFirst({ where: { clientId: c.subjectId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
    const signed = c.clockStart && c.endsAt >= endedOn; // an unsigned lead, or an ownership that ran out, has nothing to continue
    const tailUntil = signed ? tailEnd({ kind, endedOn, clockStart: c.clockStart, plan: terms?.capPlan }) : null;
    await tx.ownershipClaim.update({ where: { id: c.id }, data: { status: 'REVOKED', decisionNote: 'Partner agreement ended', endedOn: signed ? endedOn : null, tailUntil } });
    const client = await tx.client.findUnique({ where: { id: c.subjectId } });
    await audit(tx, ctx, 'Client ownership ended', 'Client', client.id, `${client.code}, ${partner.code}: ${tailUntil ? `joinings until ${ymd(tailUntil)} earn the level 1 rate` : 'later joinings earn nothing'}`);
  }
  // Joined between a death and its approval. Commission already credited is not touched.
  const after = await tx.application.findMany({ where: { capPartnerId: partner.id, joiningDate: { gt: endedOn }, entries: { none: { kind: 'CAP' } } }, include: { agreement: true, submission: true, requirement: { include: { client: true } } } });
  for (const a of after) await tx.application.update({ where: { id: a.id }, data: await capTerms(tx, a.requirement.client, a.agreement, a.feeBp, a.joiningDate, a.submission?.acceptedAt) });
}

// Returns true when the account belongs to an employee or another partner. The alert is kept, the account is not.
export async function addNomineeBank(tx, ctx, partnerId, d) {
  const p = await tx.partner.findUnique({ where: { id: partnerId }, include: { endings: { where: { kind: 'DEATH', status: 'APPROVED' } } } });
  if (!p?.endings.length) throw notFound();
  if (!p.nomineeName) throw conflict('This partner recorded no nominee.');
  const accountHash = lookupHash('bank', d.account);
  const last4 = d.account.slice(-4);
  if (await tx.partnerBankAccount.findFirst({ where: { partnerId, accountHash, forNominee: false } })) throw conflict("This is the partner's own account. Enter the nominee's account.", { field: 'account' });
  if (await tx.partnerBankAccount.findFirst({ where: { partnerId, accountHash, status: 'VERIFIED' } })) throw conflict("This is already the nominee's account.", { field: 'account' });
  if (await bankProblem(tx, ctx, p, { accountHash, last4 })) return true;
  await tx.partnerBankAccount.updateMany({ where: { partnerId, status: { in: ['PENDING', 'CHECKED'] } }, data: { status: 'REPLACED' } });
  await tx.partnerBankAccount.create({ data: { partnerId, holder: d.holder, accountEnc: encrypt(d.account), accountHash, last4, ifsc: d.ifsc, forNominee: true, enteredById: ctx.user.id } });
  await audit(tx, ctx, 'Nominee bank account entered', 'Partner', partnerId, `${p.code}, ending ${last4}, ${d.ifsc}`);
  return false;
}
