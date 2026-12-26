// Conduct rules: links to a client, the yearly declaration, reports from the public, and which payments a doubt holds.
import { policy } from '../config.js';
import { nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { addDays, dayOf, today } from '../lib/dates.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { companyKey, domainKey, emailKey, phoneKey } from '../lib/normalize.js';
import { signal, staffMatch } from './fraud.js';

// ---- people who work for a client, and their relatives (R-04) ---------------------------------
// "Apollo" and "Apollo Hospitals" are taken as one company; staff can end a wrong match.
const sameName = (a, b) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);

// Returns (partner, client, day) => why this partner cannot earn on this client, or null.
export async function clientLinks(tx, where = {}) {
  const [declared, contacts] = await Promise.all([
    tx.clientConnection.findMany({ where }), tx.clientLead.findMany({ where: { status: { in: ['ACCEPTED', 'SIGNED'] }, NOT: { clientId: null } }, select: { clientId: true, phoneKey: true, email: true } }),
  ]);
  return (partner, client, on = today()) => {
    const people = [client, ...contacts.filter((l) => l.clientId === client.id)];
    if (people.some((x) => x.phoneKey === partner.phoneKey || (x.email && emailKey(x.email) === partner.emailKey))) return `${partner.code} is the contact person at ${client.name}`;
    const own = domainKey(partner.email.split('@')[1]);
    if (own && own === client.domain) return `${partner.code} has an email address of ${client.name}`;
    const c = declared.find((x) => x.partnerId === partner.id && (!x.endedOn || x.endedOn > on) && (x.clientId ? x.clientId === client.id : sameName(x.nameKey, client.nameKey)));
    return c ? `${partner.code} or a relative works for ${c.companyName}${c.detail ? ` (${c.detail})` : ''}` : null;
  };
}
export const clientLink = async (tx, partner, client, on) => (await clientLinks(tx, { partnerId: partner.id }))(partner, client, on);

// The alert is saved first, then the company is refused.
export async function ownCompany(tx, ctx, partner, d) {
  const why = await clientLink(tx, partner, { id: null, name: d.companyName, nameKey: companyKey(d.companyName), domain: domainKey(d.domain), phoneKey: phoneKey(d.phone), email: d.email });
  if (why) await signal(tx, ctx, { code: 'CLIENT_PERSON', partnerId: partner.id, key: `lead:${companyKey(d.companyName)}`, evidence: `Tried to introduce a company: ${why}` });
  return why;
}

export async function addConnection(tx, ctx, partner, { companyName, clientId, detail }) {
  const client = clientId ? await tx.client.findUnique({ where: { id: clientId } }) : null;
  if (clientId && !client) throw notFound('Client not found.');
  const name = client?.name ?? companyName;
  if (!name) throw bad('Enter the company.', 'companyName');
  const key = client?.nameKey ?? companyKey(name);
  if (await tx.clientConnection.findFirst({ where: { partnerId: partner.id, nameKey: key, endedOn: null } })) return;
  const byStaff = !ctx.user || ctx.user.partnerId ? null : ctx.user.id;
  await tx.clientConnection.create({ data: { partnerId: partner.id, companyName: name, nameKey: key, clientId: client?.id, detail, createdById: byStaff } });
  await audit(tx, ctx, byStaff ? 'Client connection recorded' : 'Client connection declared', 'Partner', partner.id, `${partner.code}: ${name}${detail ? `, ${detail}` : ''}`);
  if (byStaff) await signal(tx, ctx, { code: 'CLIENT_PERSON', partnerId: partner.id, key: `connection:${key}`, evidence: `${partner.code} did not declare a link to ${name}` });
}

export async function endConnection(tx, ctx, id, reason) {
  const c = await tx.clientConnection.findUnique({ where: { id }, include: { partner: true } });
  if (!c) throw notFound();
  if (c.endedOn) throw conflict('This connection has already ended.');
  if (c.createdById === ctx.user.id) throw conflict('You recorded this, so another person must end it.');
  await tx.clientConnection.update({ where: { id }, data: { endedOn: today(), endedById: ctx.user.id, endReason: reason } });
  await audit(tx, ctx, 'Client connection ended', 'Partner', c.partnerId, `${c.partner.code}: ${c.companyName}. ${reason}`);
}

// ---- the yearly declaration (R-04) ------------------------------------------------------------------
export const declarationEnds = (partner) => addDays(dayOf(partner.declaredAt), policy.declarationDays);
export const declarationDue = (partner) => declarationEnds(partner) <= today();
export const mustDeclare = (partner) => { if (declarationDue(partner)) throw conflict('Sign your yearly declaration first. It is on your Profile page.'); };

export async function declare(tx, ctx, partner, { signedName, companies }) {
  if (signedName.toLowerCase() !== partner.name.toLowerCase()) throw bad(`Type your full name as it is on your account: ${partner.name}.`, 'signedName');
  const related = await staffMatch(tx, { phoneKey: partner.phoneKey, email: partner.email });
  if (related) await signal(tx, ctx, { code: 'STAFF_CONTACT', partnerId: partner.id, key: related, evidence: `${partner.code} signed the declaration, but matches ${related}` });
  for (const c of companies) await addConnection(tx, ctx, partner, c);
  await tx.partner.update({ where: { id: partner.id }, data: { declaredAt: new Date() } });
  await audit(tx, ctx, 'Yearly declaration signed', 'Partner', partner.id, `${partner.code}, terms ${policy.partnerTermsVersion}, signed as ${signedName}`);
}
// One company on each line, with who works there after a comma.
export const companyLines = (text) => String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 20).map((line) => {
  const [name, ...rest] = line.split(',');
  return { companyName: name.trim().slice(0, 160), detail: rest.join(',').trim().slice(0, 200) || undefined };
}).filter((c) => c.companyName);

// ---- which payments an open case holds (section 10.4) -------------------------------------------------
// Only the doubtful joinings, when every alert in the case names one. Otherwise null: everything is in doubt.
export async function caseHolds(tx, where = {}) {
  const open = await tx.fraudCase.findMany({ where: { ...where, status: 'OPEN' }, include: { signals: { include: { submission: true } } } });
  return new Map(open.map((c) => [c.partnerId, c.signals.length && c.signals.every((s) => s.submission) ? new Set(c.signals.map((s) => s.submission.applicationId)) : null]));
}

// Is anything in this payout under review now, though it was not when the run was prepared?
export async function doubtIn(tx, partner, entryIds) {
  const entries = await tx.commissionEntry.findMany({ where: { id: { in: entryIds }, amount: { gt: 0 } }, include: { application: { include: { requirement: { include: { client: true } } } } } });
  const held = (await caseHolds(tx, { partnerId: partner.id })).get(partner.id);
  const links = await clientLinks(tx, { partnerId: partner.id });
  return entries.some((e) => held?.has(e.applicationId) || links(partner, e.application.requirement.client, e.application.joiningDate));
}

// ---- reports from the public (R-05, section 5.5) ---------------------------------------------------------
export const REPORT_KINDS = {
  MONEY: 'Someone asked for money', FAKE: 'Fake job, offer letter or TeamLink identity', NO_CONSENT: 'Details used without permission', BRIBE: 'A gift or a share was offered or asked for', PAYMENT: 'Commission or payment problem', OTHER: 'Something else',
};

export async function fileReport(tx, { kind, about, text, name, phone, email }) {
  const code = about.toUpperCase().match(/PTR-\w+/)?.[0];
  const partner = code ? await tx.partner.findUnique({ where: { code } }) : phoneKey(about) && await tx.partner.findUnique({ where: { phoneKey: phoneKey(about) } });
  const contact = name || phone || email ? encrypt(JSON.stringify({ name, phone, email })) : null;
  const r = await tx.problemReport.create({ data: { code: await nextCode(tx, 'report', 'RPT', 4), kind, about, partnerId: partner?.id, text, contactEnc: contact, dueOn: addDays(today(), policy.reportAnswerDays) } });
  // No name, address or story here: the log is read by more people than the report.
  await audit(tx, { actorName: 'Public report form' }, 'Problem reported', 'ProblemReport', r.id, `${r.code}: ${REPORT_KINDS[kind].toLowerCase()}`);
  return r;
}

export async function answerReport(tx, ctx, id, { answer, partnerCode, openCase }) {
  const r = await tx.problemReport.findUnique({ where: { id } });
  if (!r) throw notFound();
  if (r.handledAt) throw conflict('This report was already answered.');
  const partner = partnerCode ? await tx.partner.findUnique({ where: { code: partnerCode.toUpperCase() } }) : r.partnerId && await tx.partner.findUnique({ where: { id: r.partnerId } });
  if (partnerCode && !partner) throw bad('No partner has this ID.', 'partnerCode');
  if (partner && await involved(tx, ctx.user, partner)) throw forbidden('This report involves you, so another reviewer must handle it.');
  if (openCase && !partner) throw bad('Enter the partner ID to open a case.', 'partnerCode');
  let caseId;
  if (openCase) {
    await signal(tx, ctx, { code: 'COMPLAINT', partnerId: partner.id, key: r.id, evidence: `${r.code}: ${REPORT_KINDS[r.kind].toLowerCase()}` });
    caseId = (await tx.fraudCase.findFirst({ where: { partnerId: partner.id, status: 'OPEN' } })).id;
  }
  await tx.problemReport.update({ where: { id }, data: { answer, partnerId: partner?.id ?? null, caseId, handledById: ctx.user.id, handledAt: new Date() } });
  await audit(tx, ctx, openCase ? 'Report answered, case opened' : 'Report answered', 'ProblemReport', id, r.code);
}
export const reporterOf = (r) => (r.contactEnc ? JSON.parse(decrypt(r.contactEnc)) : null);

// Text a partner will read must not say who complained about them.
export async function hideReporter(tx, partnerId, text, field) {
  const digits = text.replace(/\D/g, '');
  const low = text.toLowerCase();
  for (const r of await tx.problemReport.findMany({ where: { partnerId, NOT: { contactEnc: null } } })) {
    const { name, phone, email } = reporterOf(r);
    const named = name && name.trim().length > 2 && low.includes(name.trim().toLowerCase());
    if (named || (phone && digits.includes(phoneKey(phone))) || (email && low.includes(email))) throw bad(`This text shows who sent report ${r.code}. Take their name, phone and email out.`, field);
  }
}

// A reviewer never decides about themselves or a relative.
export async function involved(tx, me, partner) {
  return me.email === partner.email || (me.phoneKey && me.phoneKey === partner.phoneKey)
    || !!await tx.staffRelative.findFirst({ where: { userId: me.id, phoneKey: partner.phoneKey } })
    || !!(me.bankHash && await tx.partnerBankAccount.findFirst({ where: { partnerId: partner.id, accountHash: me.bankHash } }));
}
