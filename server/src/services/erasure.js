// Removing personal details for good, on request or when their time is over. Codes, dates,
// amounts and accepted terms stay, so the money and the audit log still add up.
import { policy } from '../config.js';
import { audit, hideNames } from '../lib/audit.js';
import { addDays, today, ymd } from '../lib/dates.js';
import { conflict } from '../lib/errors.js';
import { phoneKey } from '../lib/normalize.js';
import { reporterOf } from './conduct.js';
import { describeEntries } from './money.js';
import { LIVE, setStage } from './referrals.js';

export const GONE = 'Erased';
const NO_DATE = new Date('1900-01-01');
const IN_PROGRESS = ['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'];
const OPEN_DISPUTE = { status: { in: ['OPEN', 'APPEALED'] } };

// Books are kept for 8 financial years (April to March) after the year of the last entry.
export function taxKeepUntil(date) {
  const endYear = date.getUTCFullYear() + (date.getUTCMonth() >= 3 ? 1 : 0);
  return new Date(Date.UTC(endYear + policy.privacy.taxYears, 2, 31));
}
const latest = (dates) => dates.filter(Boolean).reduce((a, b) => (a > b ? a : b));

const blank = (id) => ({ name: GONE, nameKey: `erased ${id}`, dob: NO_DATE, phone: '', phoneKey: `erased:${id}`, email: '', emailKey: `erased:${id}`, city: null, experience: null, councilNo: null });

// Collects the stored files; the caller deletes them from disk after the transaction.
async function dropFiles(tx, ids) {
  const where = { id: { in: ids.filter(Boolean) } };
  const files = await tx.storedFile.findMany({ where });
  await tx.storedFile.deleteMany({ where });
  return files;
}

const submissionsOf = (tx, c) => tx.submission.findMany({ where: { OR: [{ candidateId: c.id }, { phoneKey: c.phoneKey }] } });

// ---- a candidate ----------------------------------------------------------------
export async function candidateBlocks(tx, c) {
  const submissions = await submissionsOf(tx, c);
  const claims = await tx.ownershipClaim.findMany({ where: { subjectType: 'CANDIDATE', subjectId: c.id } });
  return submissionBlocks(tx, submissions, claims);
}
async function submissionBlocks(tx, submissions, claims = []) {
  const ids = submissions.map((s) => s.id);
  const dispute = await tx.dispute.findFirst({ where: { ...OPEN_DISPUTE, OR: [{ submissionId: { in: ids } }, { claimId: { in: claims.map((x) => x.id) } }] } });
  const signal = await tx.fraudSignal.findFirst({ where: { case: { status: 'OPEN' }, OR: [{ submissionId: { in: ids } }, ...claims.map((x) => ({ dedupeKey: { endsWith: `:${x.id}` } }))] }, include: { case: true } });
  return [dispute && `dispute ${dispute.code} is open`, signal && `fraud case ${signal.case.code} is open`].filter(Boolean);
}

async function eraseSubmissions(tx, submissions, person, keep) {
  const ids = submissions.map((s) => s.id);
  for (const s of submissions) {
    await tx.submission.update({ where: { id: s.id }, data: { ...blank(s.id), note: null, internalReason: null, resumeId: null, ip: null, ...(['WAITING', 'REVIEW'].includes(s.outcome) ? { outcome: 'REFUSED' } : {}) } });
  }
  await tx.consentRequest.updateMany({ where: { submissionId: { in: ids }, status: 'PENDING' }, data: { expiresAt: new Date() } });
  // Without the name and phone these would still point at a person; the consent itself stays on record.
  if (!keep) {
    await tx.consentRequest.updateMany({ where: { submissionId: { in: ids } }, data: { ip: null, deviceId: null } });
    await tx.acceptance.updateMany({ where: { submissionId: { in: ids } }, data: { ip: null, deviceId: null, userAgent: null } });
  }
  await tx.resumePrint.deleteMany({ where: { submissionId: { in: ids } } });
  await tx.smsMessage.deleteMany({ where: { phoneKey: person.phoneKey, purpose: { in: ['CONSENT_LINK', 'CONSENT'] } } });
  await dropReporter(tx, person.phoneKey);
  await hideIn(tx, 'emailOutbox', { partnerId: { in: submissions.map((s) => s.partnerId) } }, ['subject', 'body'], person);
  await hideIn(tx, 'staffAlert', {}, ['evidence', 'reviewNote'], person);
  await hideIn(tx, 'dispute', { submissionId: { in: ids } }, ['reason', 'resolution', 'appeal'], person);
  await hideIn(tx, 'partnerNotice', { partnerId: { in: submissions.map((s) => s.partnerId) } }, ['text', 'reply'], person);
  await hideIn(tx, 'fraudSignal', { partnerId: { in: submissions.map((s) => s.partnerId) } }, ['evidence'], person);
  return dropFiles(tx, submissions.map((s) => s.resumeId));
}
// The report itself stays; who sent it goes. Contacts are encrypted, so they are compared one by one.
async function dropReporter(tx, phone) {
  for (const r of await tx.problemReport.findMany({ where: { NOT: { contactEnc: null } } })) {
    if (phoneKey(reporterOf(r).phone ?? '') === phone) await tx.problemReport.update({ where: { id: r.id }, data: { contactEnc: null } });
  }
}
async function hideIn(tx, model, where, columns, person) {
  for (const row of await tx[model].findMany({ where })) {
    const data = Object.fromEntries(columns.filter((k) => row[k]).map((k) => [k, hideNames(row[k], [person.name])]).filter(([k, v]) => v !== row[k]));
    if (Object.keys(data).length) await tx[model].update({ where: { id: row.id }, data });
  }
}

// Someone who joined is on an invoice, so the name, pay, dates and joining proof stay until the
// tax years are over; the retention job then removes them.
export async function eraseCandidate(tx, ctx, id, why) {
  const c = await tx.candidate.findUnique({ where: { id }, include: { applications: { include: { invoice: { include: { payments: true, credits: true } } } } } });
  const blocks = await candidateBlocks(tx, c);
  if (blocks.length) throw conflict(`${c.code} cannot be erased yet: ${blocks.join(', ')}.`);
  const submissions = await submissionsOf(tx, c);
  const joined = c.applications.filter((a) => a.joiningDate);
  const keepUntil = joined.length ? taxKeepUntil(latest(joined.flatMap((a) => [a.joiningDate, a.leftOn, a.invoice?.invoiceDate, ...(a.invoice?.payments ?? []).map((p) => p.receivedOn), ...(a.invoice?.credits ?? []).map((x) => x.createdAt)]))) : null;
  const keep = keepUntil && keepUntil >= today();
  const apps = c.applications.map((a) => a.id);

  const mine = { applicationId: { in: apps } };
  await tx.screeningForm.deleteMany({ where: mine });
  await tx.tierScore.updateMany({ where: mine, data: { reason: GONE } });
  await tx.candidateCheck.updateMany({ where: mine, data: { reference: null, note: GONE } });
  await tx.stageEvent.updateMany({ where: { applicationId: { in: apps }, NOT: { note: null } }, data: { note: null } });
  for (const a of c.applications.filter((x) => IN_PROGRESS.includes(x.stage))) await setStage(tx, ctx, a, 'REJECTED', 'Personal details erased');
  const files = [
    ...await eraseSubmissions(tx, submissions, c, keep),
    ...await dropFiles(tx, [...c.applications.map((a) => a.resumeId), ...(keep ? [] : c.applications.map((a) => a.joiningProofId))]),
  ];
  await tx.application.updateMany({ where: { id: { in: apps } }, data: { resumeId: null, ...(keep ? {} : { joiningProofId: null }) } });
  await tx.ownershipClaim.updateMany({ where: { subjectType: 'CANDIDATE', subjectId: c.id }, data: { decisionNote: null } });
  if (!joined.length) await tx.ownershipClaim.updateMany({ where: { subjectType: 'CANDIDATE', subjectId: c.id, status: { in: LIVE } }, data: { status: 'REVOKED' } });
  await tx.candidate.update({ where: { id }, data: { ...blank(id), ...(keep ? { name: c.name } : {}), teamlinkRef: null, erasedAt: new Date(), keepUntil: keep ? keepUntil : null } });
  await audit(tx, ctx, 'Candidate details erased', 'Candidate', id, `${c.code}: ${why}${keep ? `. Name, pay and joining proof kept for tax until ${ymd(keepUntil)}` : ''}`);
  return files;
}

// Referrals that never became a candidate.
export async function eraseSubmission(tx, ctx, id, why) {
  const s = await tx.submission.findUnique({ where: { id } });
  const blocks = await submissionBlocks(tx, [s]);
  if (blocks.length) throw conflict(`${s.code} cannot be erased yet: ${blocks.join(', ')}.`);
  const files = await eraseSubmissions(tx, [s], s, false);
  await audit(tx, ctx, 'Referral details erased', 'Submission', id, `${s.code}: ${why}`);
  return files;
}

// ---- a partner -------------------------------------------------------------------------
export async function partnerErasureBlocks(tx, p) {
  const [entries, live, openCase, confirmed, dispute, sent] = await Promise.all([
    describeEntries(tx, { partnerId: p.id }), tx.payout.findFirst({ where: { partnerId: p.id, status: { in: ['PREPARED', 'APPROVED'] } } }), tx.fraudCase.findFirst({ where: { partnerId: p.id, status: 'OPEN' } }), tx.fraudCase.findFirst({ where: { partnerId: p.id, status: 'CONFIRMED' } }),
    tx.dispute.findFirst({ where: { ...OPEN_DISPUTE, OR: [{ partnerId: p.id }, { claim: { partnerId: p.id } }] } }), tx.application.findFirst({ where: { partnerId: p.id, stage: { in: IN_PROGRESS } } }),
  ]);
  return [
    (live || entries.some((e) => !['PAID', 'CANCELLED'].includes(e.state))) && 'commission is still waiting, to be paid or to be taken back', openCase && `fraud case ${openCase.code} is open`,
    confirmed && `fraud case ${confirmed.code} was confirmed, and the record stops the same person joining again`, dispute && `dispute ${dispute.code} is open`, sent && 'their candidates are still in progress',
  ].filter(Boolean);
}

export async function erasePartner(tx, ctx, id, why) {
  const p = await tx.partner.findUnique({ where: { id }, include: { user: true, bankAccounts: { include: { payouts: true } }, payouts: true, entries: true } });
  const blocks = await partnerErasureBlocks(tx, p);
  if (blocks.length) throw conflict(`${p.code} cannot be erased yet: ${blocks.join(', ')}.`);
  const dates = [...p.payouts.map((x) => x.paidOn ?? x.createdAt), ...p.entries.map((e) => e.createdAt)];
  const keepUntil = dates.length ? taxKeepUntil(latest(dates)) : null;
  const keep = keepUntil && keepUntil >= today();
  const files = keep ? [] : await dropFiles(tx, [p.photoId]);
  const gone = `erased:${id}`;
  await tx.partner.update({
    where: { id }, data: {
      phone: '', phoneKey: gone, email: '', emailKey: gone, city: null, status: 'REJECTED', statusNote: 'Account closed and details erased at the end of use', referralCode: gone, nomineeName: null, nomineeRelation: null, nomineePhone: null, nomineeOn: null, erasedAt: new Date(), keepUntil: keep ? keepUntil : null,
      ...(keep ? {} : { name: GONE, dob: NO_DATE, photoId: null, panEnc: null, panHash: null, panLast4: null, gstin: null }),
    },
  });
  if (!keep) {
    await tx.partnerBankAccount.deleteMany({ where: { partnerId: id, payouts: { none: {} } } });
    for (const b of p.bankAccounts.filter((x) => x.payouts.length)) await tx.partnerBankAccount.update({ where: { id: b.id }, data: { holder: GONE, accountEnc: '', accountHash: `erased:${b.id}`, last4: '', ifsc: '', nameAtBank: null, status: 'REPLACED' } });
    await tx.acceptance.updateMany({ where: { partnerId: id }, data: { ip: null, deviceId: null, userAgent: null } });
  } else await tx.partnerBankAccount.updateMany({ where: { partnerId: id, status: { in: ['PENDING', 'CHECKED', 'VERIFIED'] } }, data: { status: 'REPLACED' } });
  if (p.user) {
    await tx.session.deleteMany({ where: { userId: p.user.id } });
    await tx.user.update({ where: { id: p.user.id }, data: { name: keep ? p.name : GONE, email: gone, phoneKey: null, passwordHash: 'erased', status: 'DISABLED', disabledAt: new Date(), mfaSecretEnc: null } });
  }
  await tx.submission.updateMany({ where: { partnerId: id }, data: { ip: null } });
  await tx.jobShare.deleteMany({ where: { partnerId: id } });
  await tx.ownershipClaim.updateMany({ where: { partnerId: id, status: { in: LIVE } }, data: { status: 'REVOKED' } });
  await tx.partnerNotice.deleteMany({ where: { partnerId: id } });
  for (const model of ['clientConnection', 'emailOutbox', 'detailView']) await tx[model].deleteMany({ where: { partnerId: id } });
  await tx.smsMessage.deleteMany({ where: { phoneKey: p.phoneKey, purpose: { in: ['REGISTER', 'PASSWORD', 'BANK'] } } });
  await tx.problemReport.updateMany({ where: { partnerId: id }, data: { about: GONE, text: GONE, contactEnc: null } });
  await dropReporter(tx, p.phoneKey);
  if (!keep) await tx.nameCheck.deleteMany({ where: { partnerId: id } });
  await hideIn(tx, 'payoutAudit', { payout: { partnerId: id } }, ['note'], p);
  await hideIn(tx, 'staffAlert', { partnerId: id }, ['evidence', 'reviewNote'], p);
  await hideIn(tx, 'dispute', { partnerId: id }, ['reason', 'resolution', 'appeal'], p);
  await hideIn(tx, 'fraudSignal', { partnerId: id }, ['evidence'], p);
  await audit(tx, ctx, 'Partner details erased', 'Partner', id, `${p.code}: ${why}${keep ? `. Name, PAN, bank and payment records kept for tax until ${ymd(keepUntil)}` : ''}`);
  return files;
}

// ---- contact people at companies, and TeamLink's own contact list ------------------------------
export async function eraseLeadContact(tx, ctx, id, why) {
  const l = await tx.clientLead.update({ where: { id }, data: { contactName: GONE, phone: '', phoneKey: `erased:${id}`, email: null, relationship: '' } });
  await audit(tx, ctx, 'Contact person erased', 'ClientLead', id, `${l.code}: ${why}`);
  return [];
}
export async function eraseClientContact(tx, ctx, id, why) {
  const c = await tx.client.update({ where: { id }, data: { contactName: null, phone: null, phoneKey: null, email: null } });
  await audit(tx, ctx, 'Contact person erased', 'Client', id, `${c.code}: ${why}`);
  return [];
}
export async function eraseInternalContact(tx, ctx, id, why) {
  await tx.internalContact.delete({ where: { id } });
  await audit(tx, ctx, "Entry removed from TeamLink's own contacts", 'InternalContact', id, why);
  return [];
}
export const lastActivity = (c) => latest([c.createdAt, ...c.submissions.map((s) => s.createdAt), ...c.applications.flatMap((a) => [a.createdAt, a.joiningDate, a.leftOn, ...a.events.map((e) => e.createdAt)])]);
export const olderThan = (days) => addDays(new Date(), -days);
