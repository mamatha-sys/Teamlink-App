// Candidates: who may send them, whose consent came first, and how they move to joining.
import { config, policy } from '../config.js';
import { nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { addDays, quarterStart, today, ymd } from '../lib/dates.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { differByOneDigit, emailKey, nameKey, phoneKey } from '../lib/normalize.js';
import { percentOf, shareOf } from '../lib/money.js';
import { assignCall, closeCall } from './calls.js';
import { requireChecks } from './checks.js';
import { capTerms, clientOwner, moveClientLead, slabFor } from './clients.js';
import { forwardCredit } from './credit.js';
import { recordAcceptance } from './acceptance.js';
import { relatedPartners } from './client-groups.js';
import { clientLink, mustDeclare } from './conduct.js';
import { notify, signal } from './fraud.js';
import { mailAnswer, mailDispute, mailJoined } from './mail.js';
import { earnFromInvoice } from './money.js';
import { tierFor } from './screening.js';
import { consentSignal } from './signals-submission.js';
import { rewardedElsewhere } from './rewards.js';
import { ratesOn } from './rates.js';

export const LIVE = ['PENDING', 'ACTIVE'];
const IN_PROGRESS = ['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'];
const WITH_CLIENT = ['INTERVIEW', 'SELECTED'];
const KNOWN = 'TeamLink is already in touch with this person, so this referral cannot be credited to you.';

// ---- ownership ------------------------------------------------------------------
// A candidate has one owner. It lapses after 180 days, or 30 days without movement,
// but never while the candidate is with a client.
export async function candidateOwner(tx, candidateId) {
  const claim = await tx.ownershipClaim.findFirst({ where: { subjectType: 'CANDIDATE', subjectId: candidateId, status: { in: LIVE } } });
  if (!claim) return null;
  const apps = await tx.application.findMany({ where: { candidateId, partnerId: claim.partnerId } });
  if (apps.some((a) => WITH_CLIENT.includes(a.stage))) return claim;
  const now = new Date();
  const moving = apps.some((a) => a.stage === 'JOINED' || (IN_PROGRESS.includes(a.stage) && a.updatedAt > addDays(now, -policy.idleDays)));
  if (claim.endsAt > now && moving) return claim;
  await tx.ownershipClaim.update({ where: { id: claim.id }, data: { status: 'REVOKED', decisionNote: 'Ownership period ended' } });
  return null;
}

// ---- what a job pays ---------------------------------------------------------------
export const visibleJobs = (partner) => ({
  status: 'OPEN', client: { agreements: { some: { status: 'APPROVED' } } },
  OR: [{ shares: { some: { partnerId: partner.id } } }, ...(partner.role === 'CR' ? [{ openToAll: true }] : [])],
});
export const currentAgreement = (tx, clientId) => tx.clientAgreement.findFirst({ where: { clientId, status: 'APPROVED' }, orderBy: { version: 'desc' } });

// rates: the standard rates today, from ratesOn().
export function offerFor(role, job, agreement, rates) {
  const shareBp = { CR: job.referralShareBp ?? agreement.referralShareBp, FR: rates.FR_SOURCING, CORP: rates.CORPORATE }[role];
  return {
    agreementId: agreement.id, shareBp, fullCycleBp: role === 'FR' ? rates.FR_FULL_CYCLE : null, replacementDays: agreement.replacementDays,
    // Rounded down to ₹100, on the lowest salary posted, so the card never promises too much.
    estimate: Math.floor(shareOf(percentOf(job.ctcFrom, agreement.feeBp), shareBp) / 10_000) * 10_000,
  };
}

// ---- sending a candidate --------------------------------------------------------------
// Everyone this phone or email belongs to, including one that only came with an accepted referral.
const peopleWith = (tx, { phoneKey: p, emailKey: e }) => {
  const either = [{ phoneKey: p }, { emailKey: e }];
  return tx.candidate.findMany({ where: { OR: [...either, { submissions: { some: { OR: either, outcome: 'ACCEPTED' } } }] } });
};

// Returns { submission } or { refused: AppError }. A refusal is returned, not thrown,
// so the attempt and any alert are saved before the partner is told.
export async function submitCandidate(tx, ctx, partner, jobId, data, resumeRow) {
  if (partner.role === 'CAP') throw forbidden('Client partners cannot send candidates.');
  mustDeclare(partner);
  if (data.accept !== true) throw bad('Accept the amount and the terms first.', 'accept');
  const job = await tx.requirement.findFirst({ where: { id: jobId, ...visibleJobs(partner) }, include: { client: true } });
  if (!job) throw notFound('This job is not available to you.');
  if (data.dob > addDays(today(), -18 * 365.25)) throw bad('Candidates must be 18 or older.', 'dob');
  const keys = { phoneKey: phoneKey(data.phone), emailKey: emailKey(data.email), nameKey: nameKey(data.name) };
  const { estimate, ...terms } = offerFor(partner.role, job, await currentAgreement(tx, job.clientId), await ratesOn(tx));
  const code = await nextCode(tx, 'submission', 'REF');
  const save = async (outcome, internalReason, candidateId) => {
    const resume = resumeRow && outcome !== 'BLOCKED' && outcome !== 'DUPLICATE' ? await tx.storedFile.create({ data: resumeRow }) : null;
    const s = await tx.submission.create({
      data: {
        code, partnerId: partner.id, requirementId: job.id, candidateId, name: data.name, dob: data.dob, phone: data.phone, email: data.email, ...keys, city: data.city, experience: data.experience, councilNo: data.councilNo,
        note: data.note, resumeId: resume?.id, outcome, internalReason, ...terms, estimate, termsVersion: policy.partnerTermsVersion, acceptedAt: new Date(), ip: ctx.ip,
      },
    });
    await audit(tx, ctx, `Referral ${outcome.toLowerCase()}`, 'Submission', s.id, `${code} for ${job.code} by ${partner.code}${internalReason ? `: ${internalReason}` : ''}`);
    return { submission: s, kept: !!resume };
  };
  const refuse = async (message, outcome, reason, code_, candidateId) => {
    const { submission: s } = await save(outcome, reason, candidateId);
    if (code_) await signal(tx, ctx, { code: code_, partnerId: partner.id, submissionId: s.id, key: code_ === 'TOO_MANY' ? ymd(today()) : s.id, evidence: `${code}: ${reason}` });
    return { refused: conflict(message) };
  };

  if (keys.phoneKey === partner.phoneKey || keys.emailKey === partner.emailKey) return refuse('You cannot refer yourself.', 'BLOCKED', "The phone or email is the partner's own", 'SELF_REFERRAL');
  const link = await clientLink(tx, partner, job.client);
  if (link) return refuse('People who work for this client, and their relatives, cannot refer to it.', 'BLOCKED', link, 'CLIENT_PERSON');

  const clientPartner = await clientOwner(tx, job.clientId);
  if (clientPartner && (await relatedPartners(tx, partner.id)).includes(clientPartner.partnerId)) return refuse('You cannot refer for this job. Contact TeamLink.', 'BLOCKED', `Shares a device or bank account with ${clientPartner.partner.code}, who introduced ${job.client.name}`);

  // Limits (R-17)
  const mine = { partnerId: partner.id };
  const day = await tx.submission.count({ where: { ...mine, createdAt: { gt: addDays(new Date(), -1) } } });
  if (day >= policy.submissionsPerDay) return refuse('You have reached the limit for one day. Please continue tomorrow.', 'BLOCKED', `More than ${policy.submissionsPerDay} referrals in 24 hours`, 'TOO_MANY');
  const counts = { outcome: { notIn: ['BLOCKED', 'DUPLICATE'] } };
  if (await tx.submission.count({ where: { ...mine, ...counts, requirementId: job.id } }) >= policy.submissionsPerJob) throw conflict(`You can send ${policy.submissionsPerJob} people for one job.`);
  const open = await tx.submission.count({ where: { ...mine, OR: [{ outcome: { in: ['WAITING', 'REVIEW'] } }, { application: { stage: { in: IN_PROGRESS } } }] } });
  if (open >= policy.openPerPartner) throw conflict(`You can have ${policy.openPerPartner} candidates in progress at one time.`);
  if (partner.role === 'CR' && await tx.application.count({ where: { ...mine, joiningDate: { gte: quarterStart(today()) } } }) >= policy.crPaidPerQuarter) throw conflict(`You have reached ${policy.crPaidPerQuarter} joinings this quarter. You can refer again next quarter.`);

  // People TeamLink already has (R-16)
  const since = addDays(today(), -policy.internalContactDays);
  const either = { OR: [{ phoneKey: keys.phoneKey }, { emailKey: keys.emailKey }] };
  const internal = await tx.internalContact.findFirst({ where: { ...either, lastContactOn: { gte: since } } });
  if (internal) return refuse(KNOWN, 'BLOCKED', `In TeamLink's own records, last contact ${ymd(internal.lastContactOn)}`, 'ALREADY_KNOWN');
  const matches = await peopleWith(tx, keys);
  for (const c of matches) {
    const owner = await candidateOwner(tx, c.id);
    if (owner && owner.partnerId !== partner.id) return refuse(KNOWN, 'DUPLICATE', `${c.code} is owned by another partner until ${ymd(owner.endsAt)}`, null, c.id);
    if (await tx.application.findUnique({ where: { candidateId_requirementId: { candidateId: c.id, requirementId: job.id } } })) return refuse(KNOWN, 'DUPLICATE', `${c.code} is already on this job`, null, c.id);
  }
  if (await tx.submission.findFirst({ where: { ...mine, ...either, requirementId: job.id, outcome: { in: ['WAITING', 'REVIEW'] } } })) return { refused: conflict('You already sent this person for this job.') };

  const samePerson = { nameKey: keys.nameKey, dob: data.dob, NOT: either };
  const twin = await tx.candidate.findFirst({ where: samePerson }) || await tx.submission.findFirst({ where: { ...samePerson, outcome: { in: ['WAITING', 'REVIEW', 'ACCEPTED'] } } });
  const result = matches.length > 1 ? await save('REVIEW', `Phone and email belong to two people (${matches.map((m) => m.code).join(', ')})`)
    : twin ? await save('REVIEW', `Same name and date of birth as ${twin.code}, different phone`) : await save('WAITING');
  await findLookalikes(tx, ctx, partner, result.submission);
  return result;
}

async function findLookalikes(tx, ctx, partner, s) {
  const near = await tx.candidate.findMany({ where: { OR: [{ phoneKey: { startsWith: s.phoneKey.slice(0, 5) } }, { phoneKey: { endsWith: s.phoneKey.slice(5) } }] }, take: 200 });
  for (const c of near.filter((x) => differByOneDigit(x.phoneKey, s.phoneKey))) {
    await signal(tx, ctx, { code: 'LOOKALIKE', partnerId: partner.id, submissionId: s.id, key: `${s.id}:${c.id}`, evidence: `${s.code} and ${c.code}: phone differs by one digit` });
  }
}

export async function reviewSubmission(tx, ctx, id, { samePerson, note }) {
  const s = await tx.submission.findUnique({ where: { id } });
  if (!s) throw notFound();
  if (s.outcome !== 'REVIEW') throw conflict('This referral does not need a review.');
  await tx.submission.update({ where: { id }, data: { outcome: samePerson ? 'DUPLICATE' : 'WAITING', internalReason: note } });
  await audit(tx, ctx, samePerson ? 'Review: same person' : 'Review: different person', 'Submission', id, `${s.code}: ${note}`);
}

// ---- consent ------------------------------------------------------------------------------
// services/sms.js sends this by SMS. Without a provider, staff send this one-time link to the candidate's own phone.
export async function newConsentLink(tx, ctx, submissionId) {
  const s = await tx.submission.findUnique({ where: { id: submissionId }, include: { requirement: true } });
  if (!s) throw notFound();
  if (s.outcome !== 'WAITING') throw conflict('This referral is not waiting for consent.');
  const asked = await tx.consentRequest.count({ where: { submission: { phoneKey: s.phoneKey }, createdAt: { gt: addDays(new Date(), -30) } } });
  if (asked >= policy.consentLinksPerCandidate) throw conflict(`This person was already asked ${asked} times in the last 30 days.`);
  const token = randomToken();
  await tx.consentRequest.updateMany({ where: { submissionId, status: 'PENDING' }, data: { expiresAt: new Date() } });
  await tx.consentRequest.create({ data: { submissionId, tokenHash: sha256(token), noticeVersion: policy.consentNoticeVersion, expiresAt: new Date(Date.now() + policy.consentHours * 3_600_000), createdById: ctx.user?.id ?? 'system' } });
  await audit(tx, ctx, 'Consent link made', 'Submission', s.id, s.code);
  const url = `${config.appUrl}/consent/${token}`;
  const message = `Hello ${s.name}, TeamLink would like your permission to use your details for the job "${s.requirement.title}". Please read and answer here within 3 days: ${url} TeamLink never asks candidates for money.`;
  return { url, whatsapp: `https://wa.me/91${s.phoneKey}?text=${encodeURIComponent(message)}`, hours: policy.consentHours };
}

export async function findConsent(tx, token) {
  const c = await tx.consentRequest.findUnique({ where: { tokenHash: sha256(String(token)) }, include: { submission: { include: { partner: true, application: true, requirement: { include: { client: true } } } } } });
  if (!c || (c.status === 'PENDING' && c.expiresAt <= new Date())) throw notFound('This link is not valid or has expired. Ask TeamLink for a new one.');
  return c;
}

// Referrals whose 72 hours passed without an answer. Nobody was locked by them.
export async function expireSubmissions(tx) {
  const stale = await tx.submission.findMany({ where: { outcome: 'WAITING', consents: { some: {}, every: { status: 'PENDING', expiresAt: { lte: new Date() } } } }, include: { consents: true } });
  const last = stale.filter((s) => s.consents.length >= policy.consentLinksPerCandidate);
  if (last.length) await tx.submission.updateMany({ where: { id: { in: last.map((s) => s.id) } }, data: { outcome: 'EXPIRED', internalReason: 'No answer to the consent link' } });
}

// The first candidate consent wins, not the first upload. The time is the server's.
export async function answerConsent(tx, ctx, token, agree) {
  const c = await findConsent(tx, token);
  const s = c.submission;
  if (['DENIED', 'WITHDRAWN'].includes(c.status)) throw conflict('You have already said no. TeamLink will not use your details for this job.');
  if (c.status === 'GIVEN' && agree) return 'GIVEN';
  const status = agree ? 'GIVEN' : c.status === 'GIVEN' ? 'WITHDRAWN' : 'DENIED';
  await tx.consentRequest.update({ where: { id: c.id }, data: status === 'WITHDRAWN' ? { status, withdrawnAt: new Date() } : { status, respondedAt: new Date(), ip: ctx.ip, deviceId: ctx.deviceId } });
  await audit(tx, ctx, `Consent ${status.toLowerCase()}`, 'Submission', s.id, s.code);
  if (!agree) await mailAnswer(tx, s, 'NO');
  if (agree) await recordAcceptance(tx, ctx, 'CANDIDATE_CONSENT', ctx.shown, { consentId: c.id, submissionId: s.id });
  if (status === 'WITHDRAWN') {
    if (s.application) await tx.application.update({ where: { id: s.application.id }, data: { frozen: true, frozenReason: 'Candidate withdrew consent' } });
    return status;
  }
  if (status === 'DENIED') {
    await tx.submission.update({ where: { id: s.id }, data: { outcome: 'REFUSED', internalReason: 'The candidate refused' } });
    if (!s.forwarded) await signal(tx, ctx, { code: 'CONSENT_DENIED', partnerId: s.partnerId, submissionId: s.id, key: s.id, evidence: `${s.code}: the candidate refused` });
    return status;
  }

  await consentSignal(tx, ctx, s);
  if (s.outcome !== 'WAITING') return status;
  const found = await peopleWith(tx, s);
  let candidate = found.find((x) => x.phoneKey === s.phoneKey) ?? found[0];
  let owner = candidate && await candidateOwner(tx, candidate.id);
  for (const x of found) {
    const other = await candidateOwner(tx, x.id);
    if (other && other.partnerId !== s.partnerId) { candidate = x; owner = other; }
  }
  const onJob = candidate && await tx.application.findUnique({ where: { candidateId_requirementId: { candidateId: candidate.id, requirementId: s.requirementId } } });
  if ((owner && owner.partnerId !== s.partnerId && !s.forwarded) || onJob) {
    await tx.submission.update({ where: { id: s.id }, data: { outcome: 'DUPLICATE', candidateId: candidate.id, internalReason: `${candidate.code} had already agreed to another referral` } });
    await mailAnswer(tx, s, 'NOT_CREDITED');
    return status;
  }
  // TeamLink's own list may have been updated after the partner sent this person (R-16).
  const people = [s, ...found];
  const known = !owner && await tx.internalContact.findFirst({ where: { OR: [{ phoneKey: { in: people.map((x) => x.phoneKey) } }, { emailKey: { in: people.map((x) => x.emailKey) } }], lastContactOn: { gte: addDays(today(), -policy.internalContactDays), lte: new Date(s.acceptedAt.getTime() + 330 * 60_000) } } });
  if (known) {
    await tx.submission.update({ where: { id: s.id }, data: { outcome: 'DUPLICATE', candidateId: candidate?.id, internalReason: `In TeamLink's own records, last contact ${ymd(known.lastContactOn)}` } });
    return status;
  }
  candidate ??= await tx.candidate.create({
    data: { code: await nextCode(tx, 'candidate', 'CAN'), name: s.name, nameKey: s.nameKey, dob: s.dob, phone: s.phone, phoneKey: s.phoneKey, email: s.email, emailKey: s.emailKey, city: s.city, experience: s.experience, councilNo: s.councilNo },
  });
  if (!owner && !s.forwarded) await assignCall(tx, await tx.ownershipClaim.create({ data: { subjectType: 'CANDIDATE', subjectId: candidate.id, partnerId: s.partnerId, startsAt: new Date(), endsAt: addDays(new Date(), policy.ownershipDays) } }));
  const app = await tx.application.create({
    data: { code: await nextCode(tx, 'application', 'APP'), candidateId: candidate.id, requirementId: s.requirementId, partnerId: s.partnerId, resumeId: s.resumeId, agreementId: s.agreementId, replacementDays: s.replacementDays, forwarded: s.forwarded },
  });
  await tx.stageEvent.create({ data: { applicationId: app.id, to: 'NEW' } });
  await tx.submission.update({ where: { id: s.id }, data: { outcome: 'ACCEPTED', candidateId: candidate.id, applicationId: app.id } });
  await audit(tx, ctx, 'Candidate received', 'Application', app.id, `${app.code}: ${candidate.code}, first consent through ${s.partner.code}`);
  await mailAnswer(tx, s, 'YES');
  return status;
}

// ---- the TeamLink call -------------------------------------------------------------------------
// "Who contacted you? Did anyone ask you for money?"
export async function recordCall(tx, ctx, claimId, { result, note, reason }) {
  const claim = await tx.ownershipClaim.findUnique({ where: { id: claimId } });
  if (!claim || claim.subjectType !== 'CANDIDATE') throw notFound();
  if (claim.status !== 'PENDING') throw conflict('The call for this candidate is already recorded.');
  const instead = await closeCall(tx, ctx, claim, result, reason);
  const good = result === 'CONFIRMED';
  await tx.ownershipClaim.update({ where: { id: claim.id }, data: { status: good ? 'ACTIVE' : result === 'KNOWN' ? 'REJECTED' : 'REVOKED', decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: note } });
  await audit(tx, ctx, { CONFIRMED: 'Call: candidate confirmed', KNOWN: 'Call: already known to TeamLink', UNKNOWN: 'Call: candidate does not know the partner' }[result], 'OwnershipClaim', claim.id, instead + note);
  if (good) return;
  for (const a of await tx.application.findMany({ where: { candidateId: claim.subjectId, partnerId: claim.partnerId, stage: { in: IN_PROGRESS } } })) {
    await setStage(tx, ctx, a, 'REJECTED', result === 'KNOWN' ? 'Already known to TeamLink' : 'The candidate does not know this partner');
  }
  if (result === 'UNKNOWN') {
    const c = await tx.candidate.findUnique({ where: { id: claim.subjectId } });
    await signal(tx, ctx, { code: 'CALL_DENIED', partnerId: claim.partnerId, key: claim.id, evidence: `${c.code}: ${note}`, hide: [c.name] });
    await notify(tx, ctx, claim.partnerId, `Warning: ${c.name} told TeamLink that they do not know you. The referral was cancelled. Tell us what happened.`);
  }
}

// ---- stages ------------------------------------------------------------------------------------
export const NEXT = {
  NEW: ['SCREENING', 'REJECTED'], SCREENING: ['INTERVIEW', 'REJECTED'], INTERVIEW: ['SELECTED', 'SCREENING', 'REJECTED'], SELECTED: ['REJECTED'], JOINED: [], LEFT: [], REJECTED: [],
};

export async function setStage(tx, ctx, app, to, note, data = {}) {
  const updated = await tx.application.update({ where: { id: app.id }, data: { stage: to, ...data } });
  await tx.stageEvent.create({ data: { applicationId: app.id, from: app.stage, to, note, actorId: ctx.user?.id, createdAt: new Date() } });
  await audit(tx, ctx, `Stage: ${app.stage} to ${to}`, 'Application', app.id, `${app.code}${note ? `: ${note}` : ''}`);
  if (to === 'REJECTED') await candidateOwner(tx, app.candidateId);
  return updated;
}

async function readyToAdvance(tx, app) {
  if (app.frozen) throw conflict(`This application is frozen: ${app.frozenReason}.`);
  const claim = await tx.ownershipClaim.findFirst({ where: { subjectType: 'CANDIDATE', subjectId: app.candidateId, partnerId: app.partnerId }, orderBy: { createdAt: 'desc' } });
  if (claim?.status === 'PENDING') throw conflict('Call the candidate and record the answer first.');
  if (claim?.status === 'REVOKED' && !claim.decidedAt) throw conflict('Ownership ended before TeamLink called the candidate, so this referral can only be rejected.');
}

export async function moveStage(tx, ctx, applicationId, to, { note }) {
  const app = await tx.application.findUnique({ where: { id: applicationId } });
  if (!app) throw notFound();
  if (!NEXT[app.stage].includes(to)) throw conflict(`A ${app.stage.toLowerCase()} application cannot move to ${to.toLowerCase()}.`);
  if (to === 'REJECTED' && !note) throw bad('Say why.', 'note');
  if (['INTERVIEW', 'SELECTED'].includes(to)) await requireChecks(tx, app, to);
  if (to !== 'REJECTED') await readyToAdvance(tx, app);
  return setStage(tx, ctx, app, to, note);
}

// Rates that depend on the joining day are fixed here: the CAP's year, the recruiter's
// tier and slab, and the end of the replacement period.
export async function recordJoining(tx, ctx, applicationId, { joiningDate, offeredCtc, replacementFor }, proofRow) {
  const app = await tx.application.findUnique({ where: { id: applicationId }, include: { partner: true, submission: true, agreement: true, requirement: { include: { client: true } } } });
  if (!app) throw notFound();
  if (app.stage !== 'SELECTED') throw conflict('Only a selected candidate can be marked as joined.');
  await readyToAdvance(tx, app);
  await requireChecks(tx, app, 'JOINED');
  const isFr = app.partner.role === 'FR';
  const tier = isFr ? await tierFor(tx, app) : null;
  // Terms come from the partner's own accepted submission; a dispute may have moved the candidate.
  const terms = await tx.submission.findFirst({ where: { partnerId: app.partnerId, requirementId: app.requirementId, candidateId: app.candidateId }, orderBy: { createdAt: 'asc' } }) ?? app.submission;
  let referralBp = isFr && tier === 'FULL_CYCLE' ? terms.fullCycleBp ?? policy.frFullCycleBp : terms.shareBp;
  if (isFr && tier === 'SOURCING') referralBp += await slabFor(tx, app.partnerId, joiningDate);
  const credit = app.forwarded ? await forwardCredit(tx, app, joiningDate) : null;
  if (credit) referralBp = credit.bp;
  const rewarded = referralBp > 0 && await rewardedElsewhere(tx, app, joiningDate);

  let original = null;
  if (replacementFor) {
    original = await tx.application.findUnique({ where: { id: replacementFor }, include: { invoice: { include: { credits: true } }, replacedBy: true } });
    if (!original || original.requirementId !== app.requirementId || original.stage !== 'LEFT' || original.leftOn >= original.guaranteeEnd) throw bad('Choose someone who left this job inside the replacement period.', 'replacementFor');
    if (original.replacedBy) throw conflict('That person was already replaced.');
    if (original.invoice?.credits.length) throw conflict('That invoice has a credit note, so this joining needs its own invoice.');
  }
  const now = await tx.clientAgreement.findFirst({ where: { clientId: app.requirement.clientId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  const cap = await capTerms(tx, app.requirement.client, app.agreement, now.feeBp, joiningDate, app.submission?.acceptedAt);
  const link = await clientLink(tx, app.partner, app.requirement.client, joiningDate);
  const proof = await tx.storedFile.create({ data: proofRow });
  const joined = await setStage(tx, ctx, app, 'JOINED', `Joined ${ymd(joiningDate)}`, {
    joiningDate, offeredCtc, joiningProofId: proof.id, tier, feeBp: now.feeBp, guaranteeEnd: addDays(joiningDate, app.replacementDays), replacementForId: original?.id,
    referralBp: rewarded || link ? 0 : referralBp, noReferralReason: link ?? (rewarded ? `Already rewarded for ${rewarded.code} within 12 months` : credit?.reason ?? null), creditPartnerId: credit?.partner?.id, ...cap,
  });
  await mailJoined(tx, joined, app.requirement.title);
  if (original?.invoice) await earnFromInvoice(tx, ctx, original.invoice.id);
  return joined;
}

export async function confirmGuarantee(tx, ctx, applicationId, { note }) {
  const a = await tx.application.findUnique({ where: { id: applicationId } });
  if (!a) throw notFound();
  // Someone who left after the period completed it, so the client can still confirm that.
  const completed = a.stage === 'JOINED' || (a.stage === 'LEFT' && a.leftOn >= a.guaranteeEnd);
  if (!completed || a.guaranteeConfirmedAt) throw conflict('There is nothing to confirm for this candidate.');
  if (today() < a.guaranteeEnd) throw conflict(`The replacement period runs until ${ymd(a.guaranteeEnd)}.`);
  await tx.application.update({ where: { id: a.id }, data: { guaranteeConfirmedAt: new Date(), guaranteeConfirmedById: ctx.user.id } });
  await audit(tx, ctx, 'Client confirmed the candidate is still employed', 'Application', a.id, `${a.code}: ${note}`);
}

// ---- disputes --------------------------------------------------------------------------------------
// The first decision is the reviewer's. An appeal goes to a Super Admin who did not make it.
export async function resolveDispute(tx, ctx, disputeId, { uphold, resolution }) {
  const d = await tx.dispute.findUnique({ where: { id: disputeId }, include: { claim: true } });
  if (!d) throw notFound();
  if (!['OPEN', 'APPEALED'].includes(d.status)) throw conflict('This dispute was already decided.');
  if (d.status === 'APPEALED' && ctx.user.role !== 'SUPER_ADMIN') throw forbidden('Only a Super Admin decides an appeal.');
  if (d.firstDecidedById === ctx.user.id) throw forbidden('You made the first decision, so another person must decide the appeal.');
  if (uphold) {
    if ((await tx.partner.findUnique({ where: { id: d.partnerId } })).status === 'REMOVED') throw conflict('This partner was removed, so nothing can move to them.');
    if (!d.claim || !LIVE.includes(d.claim.status)) throw conflict('There is no live ownership to move. Reject the dispute with an explanation.');
    const { subjectType, subjectId } = d.claim;
    if (subjectType === 'CLIENT') {
      const link = await clientLink(tx, await tx.partner.findUnique({ where: { id: d.partnerId } }), await tx.client.findUnique({ where: { id: subjectId } }));
      if (link) throw conflict(`This partner cannot own this client: ${link}.`);
    }
    if (subjectType === 'CANDIDATE') {
      const apps = await tx.application.findMany({ where: { candidateId: subjectId, forwarded: false } });
      if (apps.some((a) => a.joiningDate)) throw conflict('This candidate has already joined, so ownership can no longer move.');
      await tx.application.updateMany({ where: { id: { in: apps.map((a) => a.id) } }, data: { partnerId: d.partnerId } });
    }
    if (subjectType === 'CLIENT') await moveClientLead(tx, d);
    await tx.ownershipClaim.update({ where: { id: d.claim.id }, data: { status: 'REVOKED', decisionNote: `Moved by dispute ${d.code}` } });
    const pending = d.claim.status === 'PENDING'; // the call is still to be made, about the new partner
    const moved = await tx.ownershipClaim.create({
      data: { subjectType, subjectId, partnerId: d.partnerId, status: d.claim.status, endsAt: d.claim.endsAt, clockStart: d.claim.clockStart, reactivation: d.claim.reactivation, decidedById: ctx.user.id, decidedAt: pending ? null : new Date(), decisionNote: `Dispute ${d.code}` },
    });
    if (pending && subjectType === 'CANDIDATE') await assignCall(tx, moved);
  }
  await tx.dispute.update({ where: { id: d.id }, data: { status: uphold ? 'UPHELD' : 'REJECTED', resolution, resolvedById: ctx.user.id, resolvedAt: new Date(), firstDecidedById: d.firstDecidedById ?? ctx.user.id } });
  await audit(tx, ctx, uphold ? 'Dispute upheld, ownership moved' : 'Dispute rejected', 'Dispute', d.id, `${d.code}: ${resolution}`);
  await mailDispute(tx, d, uphold);
}
