// People asking about their own details (DPDP rights, V2 sections 9.2 and 12).
// One person checks who is asking; for an erasure, another person carries it out.
import { policy } from '../config.js';
import { nextCode } from '../db.js';
import { audit, hideNames } from '../lib/audit.js';
import { addDays, today, ymd } from '../lib/dates.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { emailKey, nameKey, phoneKey } from '../lib/normalize.js';
import { candidateBlocks, eraseCandidate, eraseClientContact, eraseInternalContact, eraseLeadContact, erasePartner, eraseSubmission, partnerErasureBlocks } from './erasure.js';
import { NO_CONTACT } from './retention.js';

const IN_PROGRESS = ['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'];

export async function receiveRequest(tx, ctx, d) {
  const row = await tx.privacyRequest.create({
    data: { code: await nextCode(tx, 'privacy', 'PRV', 4), kind: d.kind, name: d.name, phone: d.phone, phoneKey: phoneKey(d.phone), email: d.email, emailKey: d.email ? emailKey(d.email) : null, message: d.message, dueOn: addDays(today(), policy.privacy.requestDays) },
  });
  await audit(tx, ctx, 'Privacy request received', 'PrivacyRequest', row.id, `${row.code}: ${row.kind.toLowerCase()}, answer by ${ymd(row.dueOn)}`);
  return row;
}

// What we hold under this phone or email. Staff pick the records that really are this person's,
// because two people in a family can share an email.
const ERASE = { CANDIDATE: eraseCandidate, REFERRAL: eraseSubmission, PARTNER: erasePartner, LEAD: eraseLeadContact, CLIENT: eraseClientContact, CONTACT: eraseInternalContact };
export async function recordsFor(tx, r) {
  if (!r.phoneKey) return [];
  const either = { OR: [{ phoneKey: r.phoneKey }, ...(r.emailKey ? [{ emailKey: r.emailKey }] : [])] };
  const [candidates, partners, submissions, leads, clients, contacts] = await Promise.all([
    tx.candidate.findMany({ where: either }), tx.partner.findMany({ where: either }), tx.submission.findMany({ where: { ...either, candidateId: null }, include: { requirement: true } }),
    tx.clientLead.findMany({ where: { phoneKey: r.phoneKey } }), tx.client.findMany({ where: { phoneKey: r.phoneKey } }), tx.internalContact.findMany({ where: either }),
  ]);
  const own = new Set(candidates.map((c) => c.phoneKey)); // already covered by the candidate record
  return [
    ...await Promise.all(candidates.map(async (c) => ({ type: 'CANDIDATE', id: c.id, code: c.code, name: c.name, phone: c.phone, email: c.email, blocks: await candidateBlocks(tx, c) }))),
    ...await Promise.all(partners.map(async (p) => ({ type: 'PARTNER', id: p.id, code: p.code, name: p.name, phone: p.phone, email: p.email, blocks: await partnerErasureBlocks(tx, p) }))),
    ...submissions.filter((s) => !own.has(s.phoneKey)).map((s) => ({ type: 'REFERRAL', id: s.id, code: s.code, name: s.name, phone: s.phone, email: s.email, about: s.requirement.title, blocks: [] })),
    ...leads.map((l) => ({ type: 'LEAD', id: l.id, code: l.code, name: l.contactName, phone: l.phone, email: l.email, about: l.companyName, blocks: [] })),
    ...clients.map((c) => ({ type: 'CLIENT', id: c.id, code: c.code, name: c.contactName, phone: c.phone, email: c.email, about: c.name, blocks: [] })),
    ...contacts.map((c) => ({ type: 'CONTACT', id: c.id, code: "TeamLink's own list", name: null, phone: c.phoneKey, email: c.emailKey, blocks: [] })),
  ];
}

export async function openRequest(tx, id, kind) {
  const r = await tx.privacyRequest.findUnique({ where: { id } });
  if (!r) throw notFound();
  if (r.status !== 'OPEN') throw conflict('This request is already closed.');
  if (kind && r.kind !== kind) throw conflict('This person asked for something else.');
  if (kind && !r.identityCheckedAt) throw conflict('Check who is asking first.');
  return r;
}
async function chosen(tx, r, keys, types) {
  const all = await recordsFor(tx, r);
  const picked = all.filter((x) => keys.includes(`${x.type}:${x.id}`));
  if (!keys.length || picked.length !== new Set(keys).size) throw bad('Choose the records that belong to this person.', 'records');
  if (types && picked.some((x) => !types.includes(x.type))) throw conflict('Only candidate records can be changed here.');
  return picked;
}
const acted = (tx, ctx, r) => tx.privacyRequest.update({ where: { id: r.id }, data: { actedById: ctx.user.id, actedAt: new Date() } });

export async function checkIdentity(tx, ctx, id, note) {
  const r = await openRequest(tx, id);
  if (r.identityCheckedAt) throw conflict('The identity was already checked.');
  await tx.privacyRequest.update({ where: { id }, data: { identityCheckedById: ctx.user.id, identityCheckedAt: new Date(), identityNote: note } });
  await audit(tx, ctx, 'Privacy request: identity checked', 'PrivacyRequest', id, r.code);
}

export async function erase(tx, ctx, id, keys) {
  const r = await openRequest(tx, id, 'ERASE');
  if (r.identityCheckedById === ctx.user.id) throw conflict('You checked who is asking, so another person must erase.');
  const files = [];
  for (const x of await chosen(tx, r, keys)) files.push(...await ERASE[x.type](tx, ctx, x.id, `asked in ${r.code}`));
  await acted(tx, ctx, r);
  return files;
}

// The same result as the candidate using their own link, for every job at once.
export async function withdraw(tx, ctx, id, keys) {
  const r = await openRequest(tx, id, 'WITHDRAW');
  for (const x of await chosen(tx, r, keys, ['CANDIDATE', 'REFERRAL'])) {
    const where = x.type === 'CANDIDATE' ? { OR: [{ candidateId: x.id }, { phoneKey: r.phoneKey }] } : { id: x.id };
    const submissions = await tx.submission.findMany({ where });
    const given = { submissionId: { in: submissions.map((s) => s.id) } };
    await tx.consentRequest.updateMany({ where: { ...given, status: 'GIVEN' }, data: { status: 'WITHDRAWN', withdrawnAt: new Date() } });
    await tx.consentRequest.updateMany({ where: { ...given, status: 'PENDING' }, data: { status: 'DENIED', respondedAt: new Date() } });
    await tx.submission.updateMany({ where: { id: { in: submissions.map((s) => s.id) }, outcome: { in: ['WAITING', 'REVIEW'] } }, data: { outcome: 'REFUSED', internalReason: `The candidate refused (${r.code})` } });
    if (x.type === 'CANDIDATE') await tx.application.updateMany({ where: { candidateId: x.id, stage: { in: IN_PROGRESS } }, data: { frozen: true, frozenReason: 'Candidate withdrew consent' } });
    await audit(tx, ctx, 'Consent withdrawn on request', x.type === 'CANDIDATE' ? 'Candidate' : 'Submission', x.id, `${x.code}: asked in ${r.code}`);
  }
  await acted(tx, ctx, r);
}

export async function correct(tx, ctx, id, keys, d) {
  const r = await openRequest(tx, id, 'CORRECT');
  const picked = await chosen(tx, r, keys, ['CANDIDATE', 'REFERRAL']);
  if (picked.length !== 1) throw bad('Correct one record at a time.', 'records');
  const [x] = picked;
  const data = { ...(d.name && { name: d.name, nameKey: nameKey(d.name) }), ...(d.phone && { phone: d.phone, phoneKey: phoneKey(d.phone) }), ...(d.email && { email: d.email, emailKey: emailKey(d.email) }), ...(d.city && { city: d.city }), ...(d.dob && { dob: d.dob }) };
  if (!Object.keys(data).length) throw bad('Enter what must be corrected.', 'name');
  const keysUsed = [data.phoneKey && { phoneKey: data.phoneKey }, data.emailKey && { emailKey: data.emailKey }].filter(Boolean);
  if (x.type === 'CANDIDATE') {
    if (keysUsed.length && await tx.candidate.findFirst({ where: { NOT: { id: x.id }, OR: keysUsed } })) throw conflict('Another candidate already has this phone or email.');
    await tx.candidate.update({ where: { id: x.id }, data });
    await tx.submission.updateMany({ where: { candidateId: x.id }, data });
  } else await tx.submission.update({ where: { id: x.id }, data });
  await audit(tx, ctx, 'Details corrected on request', x.type === 'CANDIDATE' ? 'Candidate' : 'Submission', x.id, `${x.code}: ${Object.keys(d).filter((k) => d[k]).join(', ')}. Asked in ${r.code}`);
  await acted(tx, ctx, r);
}

// Everything held about the chosen records, in words, to send to the person.
export async function copyFor(tx, ctx, id, keys) {
  const r = await openRequest(tx, id, 'SEE');
  const out = [`Personal details held in the TeamLink Referral Portal on ${ymd(today())}`, `Request ${r.code}`];
  const put = (title, o) => out.push('', title, ...Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `  ${k}: ${v instanceof Date ? ymd(v) : v}`));
  const person = (c) => ({ Name: c.name, Phone: c.phone, Email: c.email, 'Date of birth': c.dob, City: c.city, Experience: c.experience, 'Council number': c.councilNo });
  const referral = (s) => ({ Job: s.requirement.title, 'Sent by partner': `${s.partner.name} (${s.partner.code})`, 'Sent on': s.createdAt, Resume: s.resumeId ? 'on file' : null, Consent: s.consents.map((c) => `${c.status.toLowerCase()}${c.respondedAt ? ` on ${ymd(c.respondedAt)}` : ''}`).join('; ') });
  const include = { partner: true, consents: true, requirement: { include: { client: true } } };
  for (const x of await chosen(tx, r, keys)) {
    if (x.type === 'CANDIDATE') {
      const c = await tx.candidate.findUnique({ where: { id: x.id }, include: { submissions: { include }, applications: { include: { events: true, checks: true, screening: true, requirement: { include: { client: true } } } } } });
      put(`Candidate ${c.code}`, person(c));
      c.submissions.forEach((s) => put(`Referral ${s.code}`, referral(s)));
      c.applications.forEach((a) => put(`Application ${a.code}`, { Job: a.requirement.title, Stage: a.stage.toLowerCase(), 'Shared with': a.events.some((e) => e.to === 'INTERVIEW') ? a.requirement.client.name : 'nobody outside TeamLink', 'Joining date': a.joiningDate, 'Yearly pay (rupees)': a.offeredCtc && a.offeredCtc / 100, 'Left on': a.leftOn }));
      c.applications.forEach((a) => a.screening.forEach((f) => put(`Answers a recruiter wrote for ${a.code}`, { 'Spoken to on': f.spokeOn, Work: f.work, Skills: f.skills, 'Reason for change': f.reason, Concerns: f.concerns })));
      c.applications.forEach((a) => a.checks.forEach((k) => put(`Check for ${a.code}`, { What: k.kind.toLowerCase().replace(/_/g, ' '), Result: k.result.toLowerCase().replace(/_/g, ' '), Reference: k.reference, Note: k.note, On: k.checkedAt })));
    } else if (x.type === 'REFERRAL') {
      const s = await tx.submission.findUnique({ where: { id: x.id }, include });
      put(`Referral ${s.code}`, { ...person(s), ...referral(s) });
    } else if (x.type === 'PARTNER') {
      if (ctx.user.role !== 'SUPER_ADMIN') throw forbidden("Only a Super Admin can copy a partner's details, because they include payments.");
      const p = await tx.partner.findUnique({ where: { id: x.id }, include: { bankAccounts: true, payouts: true, _count: { select: { submissions: true, leads: true } } } });
      put(`Partner ${p.code}`, { Name: p.name, Phone: p.phone, Email: p.email, 'Date of birth': p.dob, City: p.city, Photo: p.photoId ? 'on file' : null, 'PAN ending': p.panLast4, GSTIN: p.gstin, Status: p.status.toLowerCase(), 'Rules accepted on': p.termsAt, 'People referred': p._count.submissions, 'Companies introduced': p._count.leads, Nominee: p.nomineeName && `${p.nomineeName}, ${p.nomineeRelation}, ${p.nomineePhone}` });
      p.bankAccounts.forEach((b) => put('Bank account', { Holder: b.holder, 'Ending in': b.last4, IFSC: b.ifsc }));
      p.payouts.forEach((o) => put(`Payment ${o.number}`, { 'Amount (rupees)': o.net / 100, 'Paid on': o.paidOn }));
    } else put(`${x.type === 'CONTACT' ? 'Contact list' : `Contact person at ${x.about}`}`, { Name: x.name, Phone: x.phone, Email: x.email });
  }
  await acted(tx, ctx, r);
  await audit(tx, ctx, 'Copy of personal details made', 'PrivacyRequest', r.id, r.code);
  return `${out.join('\n')}\n`;
}

export async function closeRequest(tx, ctx, id, { refused, note }) {
  const r = await openRequest(tx, id);
  if (!refused && !r.identityCheckedAt) throw conflict('Check who is asking first.');
  if (!refused && !r.actedAt && (await recordsFor(tx, r)).length) throw conflict('Do what the person asked first, or refuse and say why.');
  await tx.privacyRequest.update({ where: { id }, data: { status: refused ? 'REFUSED' : 'DONE', closedById: ctx.user.id, closedAt: new Date(), closeNote: hideNames(note, [r.name]), ...(r.kind === 'ERASE' && !refused ? NO_CONTACT : {}) } });
  await audit(tx, ctx, refused ? 'Privacy request refused' : 'Privacy request done', 'PrivacyRequest', id, `${r.code}: ${note}`, [r.name]);
}

// For a daily reminder: open requests due within so many days, or already late.
export const requestsDue = (db, withinDays = 7) => db.privacyRequest.findMany({ where: { status: 'OPEN', dueOn: { lte: addDays(today(), withinDays) } }, orderBy: { dueOn: 'asc' }, select: { id: true, code: true, kind: true, dueOn: true } });
