// Client partners: leads, agreements, and what share of a joining the partner earns.
import { policy } from '../config.js';
import { nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { addDays, dayOf, later, quarterStart, today, yearNumber, ymd } from '../lib/dates.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { companyKey, domainKey, phoneKey } from '../lib/normalize.js';
import { mailNotice } from './mail.js';
import { endedClaim } from './tail.js';
import {
  checkCapAgreement, checkCapTerms, disclosureSigned, earlierLeads, governmentPan, groupOf, hasGovernment, headId, headOf, inGroup, levelOn, refuseOwnCompany, relatedPartners,
} from './client-groups.js';
import { clientLink, mustDeclare } from './conduct.js';
import { capRatesOn } from './rates.js';

export const panOfGstin = (gstin) => (gstin ? gstin.slice(2, 12) : null);

// The company as a group: the PAN catches another state's GSTIN.
export function sameCompany({ companyName, pan, gstin, domain, phone }) {
  const or = [{ nameKey: companyKey(companyName) }];
  const anyPan = pan ?? panOfGstin(gstin);
  if (anyPan) or.push({ pan: anyPan });
  if (domainKey(domain)) or.push({ domain: domainKey(domain) });
  if (phoneKey(phone)) or.push({ phoneKey: phoneKey(phone) });
  return { OR: or };
}
export const clientMatches = (tx, company) => tx.client.findMany({ where: sameCompany(company) });

// Ownership lasts while there is business: 12 months without an invoice ends it.
export async function clientOwner(tx, clientId, on = new Date()) {
  const claim = await tx.ownershipClaim.findFirst({ where: { subjectType: 'CLIENT', subjectId: await headId(tx, clientId), status: 'ACTIVE' }, include: { partner: true } });
  if (!claim || claim.endsAt >= on) return claim;
  if (claim.endsAt < new Date()) await tx.ownershipClaim.update({ where: { id: claim.id }, data: { status: 'REVOKED', decisionNote: 'Ownership period ended' } });
  return null;
}

// ---- leads -----------------------------------------------------------------------------
// 90 days of protection, a client meeting within 21, then 180 days before the same partner may try again.
export async function expireLeads(tx) {
  const now = new Date();
  const rows = await tx.clientLead.findMany({ where: { status: 'ACCEPTED' } });
  for (const l of rows) {
    const meetingBy = addDays(l.reviewedAt, policy.leadMeetingDays);
    const ended = l.protectedUntil < now ? l.protectedUntil : !l.meetingOn && meetingBy < now ? meetingBy : null;
    if (!ended) continue;
    const subjectId = await headId(tx, l.clientId);
    // The first invoice started the clock, so the partner keeps the client until it is signed.
    if (await tx.ownershipClaim.findFirst({ where: { subjectType: 'CLIENT', subjectId, partnerId: l.partnerId, status: 'ACTIVE', NOT: { clockStart: null } } })) continue;
    await tx.clientLead.update({ where: { id: l.id }, data: { status: 'EXPIRED', closedAt: ended } });
    await tx.ownershipClaim.updateMany({ where: { subjectType: 'CLIENT', subjectId, partnerId: l.partnerId, status: 'ACTIVE' }, data: { status: 'REVOKED', decisionNote: 'Lead expired' } });
    await audit(tx, { actorName: 'System' }, 'Client lead expired', 'ClientLead', l.id, l.code);
  }
}

export async function createLead(tx, ctx, partner, d) {
  mustDeclare(partner);
  await expireLeads(tx);
  const paidBefore = await tx.commissionEntry.findFirst({ where: { partnerId: partner.id, lines: { some: { active: true, payout: { status: 'PAID' } } } } });
  const limit = paidBefore ? policy.openLeadsAfterFirstPaid : policy.openLeads;
  if (await tx.clientLead.count({ where: { partnerId: partner.id, status: { in: ['SUBMITTED', 'ACCEPTED'] } } }) >= limit) throw conflict(`You can have ${limit} open companies at one time.`);
  const company = { ...d, pan: d.pan ?? panOfGstin(d.gstin) };
  if (!company.pan) throw bad("Enter the company's PAN or GSTIN.", 'pan');
  if (d.pan && d.gstin && panOfGstin(d.gstin) !== d.pan) throw bad('This GSTIN does not belong to this PAN.', 'gstin');
  if (governmentPan(company.pan)) throw bad('Government bodies are outside the partner programme.', 'pan');
  const refused = await refuseOwnCompany(tx, ctx, partner, company);
  if (refused) return { refused };
  const mine = await tx.clientLead.findMany({ where: { partnerId: partner.id, ...sameCompany(company) } });
  if (mine.some((l) => ['SUBMITTED', 'ACCEPTED', 'SIGNED'].includes(l.status))) throw conflict('You already sent this company.');
  const cooling = mine.find((l) => l.closedAt && l.closedAt > addDays(new Date(), -policy.leadCooldownDays));
  if (cooling) throw conflict(`Your time with this company ended. You can send it again after ${ymd(addDays(cooling.closedAt, policy.leadCooldownDays))}.`);
  const family = await tx.clientLead.findMany({ where: { partnerId: { in: await relatedPartners(tx, partner.id) }, closedAt: { gt: addDays(new Date(), -policy.leadCooldownDays) }, ...sameCompany(company) } });
  if (family.length) throw conflict('This company cannot be sent now. Contact TeamLink.');
  for (const c of await clientMatches(tx, company)) {
    if (await recentContact(tx, c.id) || await clientOwner(tx, c.id)) throw conflict('TeamLink is already working with this company.');
  }
  const { companyName, ...rest } = company;
  const row = await tx.clientLead.create({
    data: { ...rest, companyName, code: await nextCode(tx, 'lead', 'LEAD', 4), partnerId: partner.id, nameKey: companyKey(companyName), domain: domainKey(d.domain), phoneKey: phoneKey(d.phone), createdAt: new Date() },
  });
  await audit(tx, ctx, 'Client lead received', 'ClientLead', row.id, `${row.code}: ${companyName}`);
  return row;
}

// Contact with any company of the group counts.
const recentContact = async (tx, clientId) => (await groupOf(tx, clientId)).some((c) => c.lastContactOn > addDays(today(), -policy.clientContactDays));

export async function acceptLead(tx, ctx, leadId, { clientId, groupWithId, separate, isGovernment, note }) {
  await expireLeads(tx);
  const lead = await tx.clientLead.findUnique({ where: { id: leadId } });
  if (!lead) throw notFound();
  if (lead.status !== 'SUBMITTED') throw conflict('This client lead was already decided.');
  const [first] = await earlierLeads(tx, lead);
  if (first) throw conflict(`${first.code} from another partner came first. Decide that one before this.`);
  let client;
  if (clientId || groupWithId) {
    client = await tx.client.findUnique({ where: { id: clientId ?? groupWithId } });
    if (!client) throw notFound('Client not found.');
    if (await recentContact(tx, client.id)) throw conflict('TeamLink has been in contact with this client in the last 24 months.');
    if (await clientOwner(tx, client.id)) throw conflict('Another partner already owns this client.');
  }
  if (isGovernment || (client && await hasGovernment(tx, headOf(client)))) throw conflict('Government and public sector clients are outside the partner programme. Reject this lead.');
  if (!clientId) {
    const known = await tx.client.findFirst({ where: { OR: [{ pan: lead.pan }, ...(lead.gstin ? [{ gstin: lead.gstin }] : [])] } });
    if (known) throw conflict(`This is ${known.name} (${known.code}). Reject the lead, or link it to that client.`);
    const alike = groupWithId || separate ? [] : await clientMatches(tx, lead);
    if (alike.length) throw conflict(`This looks like ${alike.map((c) => c.name).join(', ')}. Say if it is the same group or a separate company.`);
    client = await tx.client.create({
      data: { code: await nextCode(tx, 'client', 'CLI', 4), name: lead.companyName, nameKey: lead.nameKey, pan: lead.pan, gstin: lead.gstin, domain: lead.domain, contactName: lead.contactName, phone: lead.phone, phoneKey: lead.phoneKey, email: lead.email, city: lead.city, groupId: groupWithId ? headOf(client) : null },
    });
  }
  const link = await clientLink(tx, await tx.partner.findUnique({ where: { id: lead.partnerId } }), client);
  if (link) throw conflict(`This partner cannot earn on this client: ${link}.`);
  const protectedUntil = addDays(new Date(), policy.leadProtectionDays);
  const reactivation = (await groupOf(tx, client.id)).some((c) => c.invoicedBefore);
  await tx.ownershipClaim.create({ data: { subjectType: 'CLIENT', subjectId: headOf(client), partnerId: lead.partnerId, status: 'ACTIVE', endsAt: protectedUntil, reactivation, decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: note } });
  await tx.clientLead.update({ where: { id: lead.id }, data: { status: 'ACCEPTED', clientId: client.id, protectedUntil, reviewNote: note, reviewedById: ctx.user.id, reviewedAt: new Date() } });
  await audit(tx, ctx, 'Client lead accepted', 'ClientLead', lead.id, `${lead.code} is ${client.code}, protected until ${ymd(protectedUntil)}`);
  return client;
}

export async function progressLead(tx, ctx, leadId, { meetingOn, extend, note }) {
  await expireLeads(tx);
  const l = await tx.clientLead.findUnique({ where: { id: leadId } });
  if (!l) throw notFound();
  if (l.status !== 'ACCEPTED') throw conflict('This lead is not open.');
  if (extend && l.extendedAt) throw conflict('This lead was already extended once.');
  const protectedUntil = extend ? addDays(l.protectedUntil, policy.leadExtensionDays) : l.protectedUntil;
  await tx.clientLead.update({ where: { id: l.id }, data: { meetingOn: meetingOn ?? l.meetingOn, protectedUntil, extendedAt: extend ? new Date() : l.extendedAt } });
  if (extend) await tx.ownershipClaim.updateMany({ where: { subjectType: 'CLIENT', subjectId: await headId(tx, l.clientId), partnerId: l.partnerId, status: 'ACTIVE' }, data: { endsAt: protectedUntil } });
  await audit(tx, ctx, extend ? 'Lead extended, proposal sent' : 'Client meeting recorded', 'ClientLead', l.id, `${l.code}: ${note ?? ymd(meetingOn)}`);
}

// The signed disclosure names the old partner, so the new one earns only after the client signs again.
export async function moveClientLead(tx, d) {
  await tx.clientLead.updateMany({ where: { client: inGroup(d.claim.subjectId), partnerId: d.claim.partnerId, status: { in: ['ACCEPTED', 'SIGNED'] } }, data: { status: 'EXPIRED', closedAt: new Date() } });
  if (d.leadId) await tx.clientLead.update({ where: { id: d.leadId }, data: { status: 'ACCEPTED', closedAt: null, reviewedAt: new Date(), protectedUntil: d.claim.endsAt } });
}

// ---- agreements ----------------------------------------------------------------------------
export const capMaxBp = (a, rates = policy.capRates) => ({ NONE: 0, FLAT: a.capFlatBp, STEP: rates[a.capLevel]?.[0] })[a.capPlan];

export async function proposeAgreement(tx, ctx, clientId, d, fileRow) {
  const client = await tx.client.findUnique({ where: { id: clientId } });
  if (!client) throw notFound('Client not found.');
  if (d.capPlan === 'FLAT' && !d.capFlatBp) throw bad("Enter the client partner's percent.", 'capFlat');
  const total = d.referralShareBp + capMaxBp(d, await capRatesOn(tx, today()));
  if (total > policy.poolCapBp) throw bad(`Shares add up to ${total / 100}%. They can never be above ${policy.poolCapBp / 100}% of the fee.`, 'referralShare');
  const { min, max } = policy.replacementDays;
  if ((d.replacementDays < min || d.replacementDays > max) && !d.exceptionReason) throw bad(`The replacement period is ${min} to ${max} days. For anything else, write the reason for the Super Admin.`, 'replacementDays');
  const owner = await clientOwner(tx, clientId);
  if (owner && d.capPlan !== 'NONE' && !d.capDisclosure) throw bad("The client's signatory must sign the partner disclosure first.", 'capDisclosure');
  await checkCapTerms(tx, client, d);
  const file = await tx.storedFile.create({ data: fileRow });
  const last = await tx.clientAgreement.findFirst({ where: { clientId }, orderBy: { version: 'desc' } });
  const a = await tx.clientAgreement.create({ data: { ...d, clientId, fileId: file.id, version: (last?.version ?? 0) + 1, createdById: ctx.user.id } });
  await audit(tx, ctx, 'Client agreement entered', 'ClientAgreement', a.id, describe(a));
  return a;
}
const describe = (a) => `v${a.version}: fee ${a.feeBp / 100}%, replacement ${a.replacementDays} days, referral share ${a.referralShareBp / 100}%, client partner ${a.capPlan === 'STEP' ? `level ${a.capLevel}` : a.capPlan === 'FLAT' ? `${a.capFlatBp / 100}%` : 'none'}${a.exceptionReason ? `, exception: ${a.exceptionReason}` : ''}`;

export async function decideAgreement(tx, ctx, id, approve) {
  const a = await tx.clientAgreement.findUnique({ where: { id } });
  if (!a) throw notFound();
  if (a.status !== 'DRAFT') throw conflict('This agreement was already decided.');
  if (a.createdById === ctx.user.id) throw conflict('You entered this agreement, so another person must check it.');
  const claim = approve ? await clientOwner(tx, a.clientId) : null;
  if (claim) await checkCapAgreement(tx, ctx, a);
  await tx.clientAgreement.update({ where: { id }, data: { status: approve ? 'APPROVED' : 'REJECTED', decidedById: ctx.user.id, decidedAt: new Date() } });
  await audit(tx, ctx, approve ? 'Client agreement approved' : 'Client agreement rejected', 'ClientAgreement', id, describe(a));
  if (!claim) return;
  // A lower share on a running client needs 60 days' written notice (R-37).
  const before = claim.clockStart && await tx.clientAgreement.findFirst({ where: { clientId: a.clientId, status: 'APPROVED', version: { lt: a.version } }, orderBy: { version: 'desc' } });
  if (before && capMaxBp(a) < capMaxBp(before)) {
    const from = addDays(today(), policy.rateNoticeDays);
    const client = await tx.client.findUnique({ where: { id: a.clientId } });
    await tx.partnerNotice.create({ data: { partnerId: claim.partnerId, text: `Your share on ${client.name} changes from ${planOf(before)} to ${planOf(a)}. Candidates sent before ${ymd(from)} keep the present share.`, replyBy: from, createdById: ctx.user.id } });
    await audit(tx, ctx, 'Notice of a lower client partner share', 'Client', a.clientId, `${claim.partner.code}, from ${ymd(from)}`);
  }
  // Signing starts the partner's clock. A renewal does not restart it.
  const clockStart = claim.clockStart && claim.clockStart < a.signedOn ? claim.clockStart : a.signedOn;
  await tx.ownershipClaim.update({ where: { id: claim.id }, data: { clockStart, endsAt: claim.clockStart ? claim.endsAt : addDays(a.signedOn, policy.clientIdleDays) } });
  await tx.clientLead.updateMany({ where: { client: inGroup(claim.subjectId), partnerId: claim.partnerId, status: 'ACCEPTED' }, data: { status: 'SIGNED' } });
}

// ---- the client partner's rate ------------------------------------------------------------------
// Notice given, 30 days passed, and no follow-up since: the partner is no longer active on this client.
export async function capInactive(tx, claim, on) {
  if (!claim.noticeOn || on <= addDays(claim.noticeOn, policy.noticeDays)) return false;
  return !await tx.followUp.findFirst({ where: { partnerId: claim.partnerId, invoice: { client: inGroup(claim.subjectId) }, doneOn: { gte: claim.noticeOn, lte: addDays(claim.noticeOn, policy.noticeDays) } } });
}

const planOf = (a) => (a.capPlan === 'STEP' ? `level ${a.capLevel}` : a.capPlan === 'FLAT' ? `${a.capFlatBp / 100}%` : 'no share');
// The client partner's plan for a candidate sent on this day. A lower plan starts 60 days after its approval.
export async function capPlanFor(tx, agreement, sentAt) {
  if (!sentAt || agreement.decidedAt == null || sentAt >= addDays(dayOf(agreement.decidedAt), policy.rateNoticeDays)) return agreement;
  const older = await tx.clientAgreement.findFirst({ where: { clientId: agreement.clientId, status: 'APPROVED', version: { lt: agreement.version } }, orderBy: { version: 'desc' } });
  if (!older) return agreement;
  const before = await capPlanFor(tx, older, sentAt);
  return capMaxBp(before) > capMaxBp(agreement) ? before : agreement;
}

// Worked out for the year in which the candidate joins, not the year they were sent.
export async function capTerms(tx, client, accepted, feeBp, joiningDate, sentAt) {
  const agreement = await capPlanFor(tx, accepted, sentAt);
  const none = { capPartnerId: null, capBp: null, capLateBp: null, capYear: null, capLevel: null };
  const claim = await endedClaim(tx, client.id, joiningDate) ?? await clientOwner(tx, client.id, joiningDate);
  if (!claim || agreement.capPlan === 'NONE' || await hasGovernment(tx, claim.subjectId) || !await disclosureSigned(tx, claim)) return none;
  if (await clientLink(tx, claim.partner, client, joiningDate)) return none;
  const year = yearNumber(claim.clockStart ?? joiningDate, joiningDate);
  // The standard rates of the day the client signed: a later change is for clients not signed yet (R-37).
  const rates = await capRatesOn(tx, claim.clockStart ?? joiningDate);
  const step = (l) => rates[l][Math.min(year, 3) - 1];
  const level = await levelOn(tx, claim.subjectId, agreement, joiningDate);
  let bp = agreement.capPlan === 'FLAT' ? agreement.capFlatBp : step(level);
  let late = agreement.capPlan === 'STEP' && level > 1 ? step(level - 1) : bp / 2;
  const tail = claim.endedOn && joiningDate > claim.endedOn;
  if (tail) {
    bp = Math.min(bp, step(1));
    late = bp / 2;
  }
  if (claim.reactivation) {
    bp = joiningDate <= addDays(claim.clockStart ?? joiningDate, policy.capReactivationDays) ? policy.capReactivationBp : 0;
    late = bp / 2;
  }
  if (feeBp < policy.minFeeBp) { bp /= 2; late /= 2; }
  if ((year > 3 || agreement.capPlan === 'FLAT') && await capInactive(tx, claim, tail ? claim.endedOn : joiningDate)) { bp = 0; late = 0; }
  return { capPartnerId: claim.partnerId, capBp: Math.floor(bp), capLateBp: Math.floor(late), capYear: year, capLevel: tail ? 1 : agreement.capPlan === 'STEP' ? level : null };
}

// Marginal: only joinings above a step get the higher rate.
// Family accounts are counted together. Someone who left inside the replacement period earned nothing
// and does not count, so a free replacement is not a second joining.
export async function slabFor(tx, partnerId, joiningDate) {
  const { familyId } = await tx.partner.findUnique({ where: { id: partnerId } });
  const joined = await tx.application.findMany({ where: { ...(familyId ? { partner: { familyId } } : { partnerId }), joiningDate: { gt: addDays(joiningDate, -policy.slabDays), lte: joiningDate } } });
  const before = joined.filter((a) => !(a.stage === 'LEFT' && a.leftOn < a.guaranteeEnd)).length;
  return policy.slabs.find((s) => before + 1 <= s.upTo).addBp;
}

// ---- payment follow-up ---------------------------------------------------------------------------
export async function recordFollowUp(tx, ctx, partner, invoiceId, { how, outcome }) {
  const inv = await tx.clientInvoice.findUnique({ where: { id: invoiceId } });
  const claim = inv && await clientOwner(tx, inv.clientId);
  if (!claim || claim.partnerId !== partner.id) throw notFound();
  await tx.followUp.create({ data: { invoiceId, partnerId: partner.id, how, outcome, doneOn: today() } });
  await audit(tx, ctx, 'Payment follow-up', 'ClientInvoice', invoiceId, `${inv.number}, ${how.toLowerCase()}: ${outcome}`);
}

// How many of the last two full quarters had an invoice unpaid on its due date, and no follow-up.
export async function missedQuarters(tx, claim) {
  let missed = 0;
  const since = claim.clockStart ?? claim.startsAt; // earlier invoices were not this partner's
  for (const back of [1, 2]) {
    const from = quarterStart(today(), back);
    const due = await tx.clientInvoice.findMany({ where: { client: inGroup(claim.subjectId), dueOn: { gte: later(from, since), lt: quarterStart(today(), back - 1) } }, include: { payments: true, followUps: { where: { partnerId: claim.partnerId } } } });
    const unpaid = (i) => i.payments.filter((p) => p.receivedOn <= i.dueOn).reduce((n, p) => n + p.amount, 0) < i.total;
    if (due.some((i) => unpaid(i) && !i.followUps.length)) missed += 1;
  }
  return missed;
}

export async function giveNotice(tx, ctx, clientId) {
  const claim = await clientOwner(tx, clientId);
  if (!claim) throw notFound();
  if (claim.noticeOn && addDays(claim.noticeOn, policy.noticeDays) > today()) throw conflict('A notice is already running.');
  if (await missedQuarters(tx, claim) < 2) throw conflict('Notice needs two quarters in a row without follow-up.');
  await tx.ownershipClaim.update({ where: { id: claim.id }, data: { noticeOn: today() } });
  const c = await tx.client.findUnique({ where: { id: clientId } });
  const sent = await tx.partnerNotice.create({ data: { partnerId: claim.partnerId, text: `No payment follow-up was recorded for ${c.name} in the last two quarters. Record one within ${policy.noticeDays} days, or your commission on this client will stop.`, replyBy: addDays(today(), policy.noticeDays), createdById: ctx.user.id } });
  await mailNotice(tx, sent);
  await audit(tx, ctx, 'Inactivity notice given', 'Client', clientId, claim.partner.code);
}
