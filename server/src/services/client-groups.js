// Client groups, company checks and the client partner's level (R-06, R-09, R-10, R-11).
import { policy } from '../config.js';
import { audit } from '../lib/audit.js';
import { addDays, later, quarterStart, today, yearNumber, ymd } from '../lib/dates.js';
import { AppError, bad, conflict, notFound } from '../lib/errors.js';
import { domainKey, phoneKey } from '../lib/normalize.js';
import { capMaxBp, clientOwner, panOfGstin, sameCompany } from './clients.js';
import { capRatesOn } from './rates.js';
import { signal, staffMatch } from './fraud.js';

// ---- groups ----------------------------------------------------------------------------
// Companies with the same owners are one client. Ownership and the clock sit on the head.
export const headOf = (client) => client.groupId ?? client.id;
export const inGroup = (headId) => ({ OR: [{ id: headId }, { groupId: headId }] });
export async function headId(tx, clientId) {
  const c = await tx.client.findUnique({ where: { id: clientId }, select: { id: true, groupId: true } });
  return c ? headOf(c) : clientId;
}
export const groupOf = async (tx, clientId) => tx.client.findMany({ where: inGroup(await headId(tx, clientId)), orderBy: { createdAt: 'asc' } });

// Other clients that share a website, name, phone or director with this one.
export async function lookalikes(tx, client) {
  const or = [...sameCompany({ companyName: client.name, ...client }).OR, ...(client.directors.length ? [{ directors: { hasSome: client.directors } }] : [])];
  const rows = (await tx.client.findMany({ where: { OR: or } })).filter((c) => headOf(c) !== headOf(client));
  return rows.map((c) => ({ id: c.id, code: c.code, name: c.name, why: c.directors.some((d) => client.directors.includes(d)) ? 'Same director' : c.domain && c.domain === client.domain ? 'Same website' : 'Similar name or phone' }));
}

// The older registration keeps the client, and the clock never moves forward.
export async function joinGroup(tx, ctx, clientId, withId, reason) {
  const [head, other] = [await headId(tx, withId), await headId(tx, clientId)];
  const [a, b] = await Promise.all([head, other].map((id) => tx.client.findUnique({ where: { id } })));
  if (!a || !b) throw notFound('Client not found.');
  if (head === other) throw conflict('These companies are already in one group.');
  const sides = [];
  for (const id of [head, other]) sides.push({ id, claim: await clientOwner(tx, id), invoiced: !!await tx.client.findFirst({ where: { ...inGroup(id), invoicedBefore: true } }) });
  const began = (s) => s.claim.clockStart ?? s.claim.startsAt;
  const owned = sides.filter((s) => s.claim).sort((x, y) => began(x) - began(y));
  await tx.client.updateMany({ where: inGroup(other), data: { groupId: head } });
  let detail = 'no client partner';
  if (owned.length) {
    const [{ id, claim }, second] = owned;
    const alone = sides.find((s) => s.id !== id && !s.claim);
    if (second) await tx.ownershipClaim.update({ where: { id: second.claim.id }, data: { status: 'REVOKED', decisionNote: `${b.code} joined the group of ${a.code}` } });
    const same = second?.claim.partnerId === claim.partnerId;
    const clocks = [claim, same && second.claim].map((c) => c && c.clockStart).filter(Boolean).sort((x, y) => x - y);
    await tx.ownershipClaim.update({
      where: { id: claim.id },
      data: { subjectId: head, clockStart: clocks[0] ?? null, endsAt: same ? later(claim.endsAt, second.claim.endsAt) : claim.endsAt, reactivation: claim.reactivation || !!alone?.invoiced, noticeOn: claim.noticeOn ?? (same ? second.claim.noticeOn : null) },
    });
    detail = `owner ${claim.partner.code}${second && !same ? `, no longer ${second.claim.partner.code}` : ''}`;
  }
  await tx.capLevelReview.updateMany({ where: { clientId: other }, data: { clientId: head } });
  await audit(tx, ctx, 'Clients joined into one group', 'Client', clientId, `${b.code} with ${a.code}, ${detail}: ${reason}`);
}

// ---- government ------------------------------------------------------------------------------
// The fourth letter of a PAN, and three letters of a CIN, name government bodies and companies.
export const governmentPan = (pan) => ['G', 'L'].includes(pan?.[3]);
const governmentCin = (cin) => ['GOI', 'SGC'].includes(cin?.slice(12, 15));
// Nothing more is earned on these, also on people who already joined (services/money.js).
export const hasGovernment = async (tx, head) => !!await tx.client.findFirst({ where: { ...inGroup(head), isGovernment: true } });

export async function setGovernment(tx, ctx, clientId, isGovernment, reason) {
  const c = await tx.client.findUnique({ where: { id: clientId } });
  if (!c) throw notFound();
  if (!isGovernment && (governmentPan(c.pan) || governmentCin(c.cin))) throw conflict('The PAN or CIN shows that this is a government body.');
  await tx.client.update({ where: { id: c.id }, data: { isGovernment } });
  await audit(tx, ctx, isGovernment ? 'Client marked as government' : 'Client no longer marked as government', 'Client', c.id, `${c.code}: ${reason}`);
}

// ---- company checks ----------------------------------------------------------------------------
export const CIN = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;

export async function recordKyc(tx, ctx, clientId, { gstin, cin, directors, registeredOn, note }) {
  const c = await tx.client.findUnique({ where: { id: clientId } });
  if (!c) throw notFound();
  const pan = panOfGstin(gstin);
  if (c.pan && c.pan !== pan) throw bad(`This GSTIN does not belong to the client's PAN, ${c.pan}.`, 'gstin');
  if (await tx.client.findFirst({ where: { OR: [{ pan }, { gstin }], NOT: { id: c.id } } })) throw conflict('Another client has this PAN.', { field: 'gstin' });
  // Only companies have a CIN. Firms, LLPs, trusts and sole owners do not.
  if (pan[3] === 'C' && !cin) throw bad('This PAN belongs to a company, so enter its CIN.', 'cin');
  if (cin && !directors.length) throw bad('Enter the DIN of each director.', 'directors');
  if (cin && Number(cin.slice(8, 12)) !== registeredOn.getUTCFullYear()) throw bad(`The CIN says the company was registered in ${cin.slice(8, 12)}.`, 'registeredOn');
  if (registeredOn > today()) throw bad('The date is in the future.', 'registeredOn');
  const isGovernment = c.isGovernment || governmentPan(pan) || governmentCin(cin);
  const row = await tx.client.update({ where: { id: c.id }, data: { pan, gstin: c.gstin ?? gstin, cin: cin ?? null, directors, registeredOn, isGovernment, kycNote: note, kycById: ctx.user.id, kycAt: new Date() } });
  await audit(tx, ctx, 'Client company checked', 'Client', c.id, `${c.code}: registered ${ymd(registeredOn)}${isGovernment ? ', government' : ''}. ${note}`);
  return row;
}
const oldEnough = (c) => yearNumber(c.registeredOn, today()) > 1;

// What must be true before an agreement that pays a client partner is approved (R-10).
export async function checkCapAgreement(tx, ctx, a) {
  if (a.capPlan === 'NONE') return;
  const c = await tx.client.findUnique({ where: { id: a.clientId } });
  if (!a.capDisclosure || !a.capSignatory) throw conflict("The client's signatory has not signed the partner disclosure. Reject this agreement and enter it again.");
  if (!c.kycAt) throw conflict('Check the company first: GSTIN, CIN and registration date.');
  if (c.kycById === ctx.user.id) throw conflict('You checked this company, so another person must approve the agreement.');
  if (!oldEnough(c)) throw conflict(`This company is less than 12 months old (${ymd(c.registeredOn)}), so no client partner can earn on it yet.`);
}

const HR = /\b(hr|h\.r|human resources?|talent|recruit\w*|people (team|ops|operations|partner))\b/i;
export async function checkCapTerms(tx, client, d) {
  if (d.capPlan === 'NONE') return;
  if (await hasGovernment(tx, headOf(client))) throw bad('No client partner can earn on a government or public sector client.', 'capPlan');
  if (d.capDisclosure && !d.capSignatory) throw bad('Write the name and position of the person who signed the partner disclosure.', 'capSignatory');
  if (HR.test(d.capSignatory ?? '')) throw bad('The disclosure must be signed by an authorised signatory, not by HR.', 'capSignatory');
  const [top] = await tx.requirement.findMany({ where: { clientId: client.id, status: 'OPEN', NOT: { referralShareBp: null } }, orderBy: { referralShareBp: 'desc' }, take: 1 });
  if (top && top.referralShareBp + capMaxBp(d, await capRatesOn(tx, today())) > policy.poolCapBp) throw bad(`With the referrer share set for ${top.code}, the total goes above ${policy.poolCapBp / 100}% of the fee.`, 'capPlan');
}

// The partner whose name is on the signed disclosure. No signature, no commission.
export async function disclosureSigned(tx, claim) {
  const leads = await tx.clientLead.findMany({ where: { partnerId: claim.partnerId, client: inGroup(claim.subjectId) }, select: { status: true } });
  return !leads.length || leads.some((l) => l.status === 'SIGNED');
}

// ---- the client partner's level ------------------------------------------------------------------
export async function levelOn(tx, head, agreement, date) {
  const r = await tx.capLevelReview.findFirst({ where: { clientId: head, fromDate: { lte: date } }, orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }] });
  return r?.level ?? agreement.capLevel;
}
export async function reviewLevel(tx, ctx, clientId, { level, reason }) {
  const head = await headId(tx, clientId);
  const claim = await clientOwner(tx, head);
  if (!claim) throw conflict('No partner introduced this client.');
  const members = (await groupOf(tx, head)).map((c) => c.id);
  for (const id of members) {
    const a = await tx.clientAgreement.findFirst({ where: { clientId: id, status: 'APPROVED' }, orderBy: { version: 'desc' } });
    if (a?.capPlan !== 'STEP') continue;
    const job = await tx.requirement.aggregate({ where: { clientId: id, status: 'OPEN' }, _max: { referralShareBp: true } });
    if (Math.max(a.referralShareBp, job._max.referralShareBp ?? 0) + capMaxBp({ capPlan: 'STEP', capLevel: level }, await capRatesOn(tx, today())) > policy.poolCapBp) throw bad(`With the referrer share, the total goes above ${policy.poolCapBp / 100}% of the fee.`, 'level');
  }
  const fromDate = quarterStart(today(), -1);
  await tx.capLevelReview.create({ data: { clientId: head, level, fromDate, reason, decidedById: ctx.user.id } });
  await audit(tx, ctx, 'Client partner level set', 'Client', clientId, `${claim.partner.code}: level ${level} from ${ymd(fromDate)}. ${reason}`);
}

// Who asks the client for the money: the partner first, with a manager after 30 days, TeamLink alone after 90 (R-40).
export function chasedBy(inv) {
  if (today() > addDays(inv.dueOn, policy.latePaymentDays)) return 'TEAMLINK';
  return today() > addDays(inv.dueOn, policy.followUpDays.at(-1)) ? 'MANAGER' : 'PARTNER';
}

// ---- leads --------------------------------------------------------------------------------------------
// Five working days, Monday to Friday. Public holidays are not known here.
export function decideBy(from) {
  let d = new Date(Math.floor((from.getTime() + 330 * 60_000) / 86_400_000) * 86_400_000);
  for (let left = policy.leadDecisionDays; left > 0;) {
    d = addDays(d, 1);
    if (![0, 6].includes(d.getUTCDay())) left -= 1;
  }
  return d;
}

// Partners seen on one device or bank account, unless a reviewer cleared it.
export async function relatedPartners(tx, partnerId) {
  const rows = await tx.fraudSignal.findMany({ where: { partnerId, code: { in: ['SHARED_DEVICE', 'SHARED_BANK'] }, OR: [{ caseId: null }, { case: { status: { not: 'CLEARED' } } }] } });
  return [...new Set(rows.flatMap((s) => s.dedupeKey.split(':').slice(2)))].filter((id) => id !== partnerId);
}

// A partner who works for the client. Returned, not thrown, so the alert is saved.
export async function refuseOwnCompany(tx, ctx, partner, d) {
  const mail = domainKey(partner.email.split('@')[1]);
  if (phoneKey(d.phone) !== partner.phoneKey && !(mail && mail === domainKey(d.domain))) return null;
  await signal(tx, ctx, { code: 'CLIENT_PERSON', partnerId: partner.id, key: `lead:${d.pan ?? panOfGstin(d.gstin)}`, evidence: `${partner.code} tried to introduce ${d.companyName}, with their own phone or company email` });
  return new AppError(409, 'You cannot introduce a company you work for.');
}

export const earlierLeads = (tx, lead) => tx.clientLead.findMany({
  where: { ...sameCompany(lead), status: 'SUBMITTED', createdAt: { lt: lead.createdAt }, NOT: { partnerId: lead.partnerId } }, orderBy: { createdAt: 'asc' },
});

// Things for the Super Admin to look at. None of them proves anything.
export async function leadHints(tx, lead) {
  const words = (s) => s.toLowerCase().split(/[^\p{L}\p{M}]+/u).filter((x) => x.length > 3);
  const mail = domainKey(lead.email?.split('@')[1]);
  const staff = await staffMatch(tx, { phoneKey: lead.phoneKey, email: lead.email });
  return [
    ...(await earlierLeads(tx, lead)).map((l) => `${l.code} from another partner came first`),
    (!mail || mail !== lead.domain) && 'No email at the company website',
    words(lead.partner.name).some((x) => words(lead.contactName).includes(x)) && 'Partner and decision maker share a name',
    staff && `Decision maker's contact belongs to ${staff}`,
  ].filter(Boolean);
}
