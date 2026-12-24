// Referral intake and ownership: who introduced a candidate or a client.
import { config, policy } from '../config.js';
import { nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { addDays } from '../lib/dates.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { companyKey, differByOneDigit, domainKey, emailKey, nameKey, phoneKey } from '../lib/normalize.js';
import { signal } from './fraud.js';

const LIVE = ['PENDING', 'ACTIVE'];

export async function liveClaim(tx, subjectType, subjectId) {
  const claim = await tx.ownershipClaim.findFirst({ where: { subjectType, subjectId, status: { in: LIVE } } });
  if (!claim || claim.endsAt > new Date()) return claim;
  await tx.ownershipClaim.update({ where: { id: claim.id }, data: { status: 'REVOKED', decisionNote: 'Ownership period ended' } });
  return null;
}

export const visibleJobs = (partner) => ({
  status: 'OPEN',
  OR: [{ shares: { some: { partnerId: partner.id } } }, ...(partner.role === 'CR' ? [{ openToAll: true }] : [])],
});

// Takes one referral and decides it. Every attempt leaves a Submission row,
// and the partner-facing reply never says why a referral was not credited.
export async function submitCandidate(tx, ctx, partner, jobId, data, resumeRow) {
  if (partner.role === 'CAP') throw forbidden('Client partners cannot send candidates.');
  const job = await tx.requirement.findFirst({ where: { id: jobId, ...visibleJobs(partner) } });
  if (!job) throw notFound('This job is not available to you.');
  const pKey = phoneKey(data.phone);
  const eKey = emailKey(data.email);
  const nKey = nameKey(data.name);

  const since = new Date(Date.now() - 86_400_000);
  const recent = await tx.submission.count({ where: { partnerId: partner.id, createdAt: { gt: since } } });
  if (recent >= policy.maxSubmissionsPerDay) {
    // The caller commits the signal, then refuses the request.
    await signal(tx, ctx, { code: 'TOO_MANY', severity: 'MEDIUM', partnerId: partner.id, key: since.toISOString().slice(0, 10), evidence: `${recent} referrals in 24 hours` });
    return { limited: true };
  }

  const code = await nextCode(tx, 'submission', 'REF');
  const base = { code, partnerId: partner.id, requirementId: job.id, name: data.name, phone: data.phone, email: data.email, note: data.note, ip: ctx.ip };
  const refuse = async (outcome, internalReason, candidateId) => {
    const s = await tx.submission.create({ data: { ...base, outcome, internalReason, candidateId } });
    await audit(tx, ctx, outcome === 'BLOCKED' ? 'Referral blocked' : 'Referral not credited', 'Submission', s.id, `${code}: ${internalReason}`);
    return { submission: s };
  };

  if (pKey === partner.phoneKey || eKey === partner.emailKey) {
    const result = await refuse('BLOCKED', "The candidate's phone or email is the partner's own");
    await signal(tx, ctx, { code: 'SELF_REFERRAL', severity: 'HIGH', partnerId: partner.id, key: result.submission.id, evidence: `${code} used the partner's own phone or email` });
    return result;
  }

  const matches = await tx.candidate.findMany({ where: { OR: [{ phoneKey: pKey }, { emailKey: eKey }] } });
  if (matches.length > 1) return refuse('DUPLICATE', `Phone and email belong to two known people (${matches.map((m) => m.code).join(', ')})`, matches[0].id);
  let candidate = matches[0];
  if (candidate) {
    const claim = await liveClaim(tx, 'CANDIDATE', candidate.id);
    if (claim && claim.partnerId !== partner.id) return refuse('DUPLICATE', `${candidate.code} is owned by another partner until ${claim.endsAt.toISOString().slice(0, 10)}`, candidate.id);
    if (!claim && await tx.ownershipClaim.findFirst({ where: { subjectType: 'CANDIDATE', subjectId: candidate.id, status: 'REJECTED' } })) {
      return refuse('DUPLICATE', `${candidate.code} was already known to TeamLink`, candidate.id);
    }
    if (await tx.application.findUnique({ where: { candidateId_requirementId: { candidateId: candidate.id, requirementId: job.id } } })) {
      return refuse('DUPLICATE', `${candidate.code} is already on this job`, candidate.id);
    }
    if (!claim) await claimFor(tx, 'CANDIDATE', candidate.id, partner.id);
  } else {
    candidate = await tx.candidate.create({
      data: { code: await nextCode(tx, 'candidate', 'CAN'), name: data.name, nameKey: nKey, phone: data.phone, phoneKey: pKey, email: data.email, emailKey: eKey, city: data.city, experience: data.experience },
    });
    await claimFor(tx, 'CANDIDATE', candidate.id, partner.id);
  }

  const resume = resumeRow ? await tx.storedFile.create({ data: resumeRow }) : null;
  const application = await tx.application.create({
    data: { code: await nextCode(tx, 'application', 'APP'), candidateId: candidate.id, requirementId: job.id, partnerId: partner.id, resumeId: resume?.id },
  });
  await tx.stageEvent.create({ data: { applicationId: application.id, to: 'NEW', actorId: ctx.user?.id } });
  const submission = await tx.submission.create({ data: { ...base, outcome: 'ACCEPTED', candidateId: candidate.id, applicationId: application.id } });
  await audit(tx, ctx, 'Referral received', 'Application', application.id, `${code}: ${candidate.code} for ${job.code} by ${partner.code}`);
  await findLookalikes(tx, ctx, partner, candidate, application.id);
  return { submission, application, kept: !!resume };
}

const claimFor = (tx, subjectType, subjectId, partnerId, extra = {}) => tx.ownershipClaim.create({
  data: { subjectType, subjectId, partnerId, endsAt: addDays(new Date(), policy.ownershipDays), ...extra },
});

async function findLookalikes(tx, ctx, partner, candidate, applicationId) {
  const near = await tx.candidate.findMany({
    where: { NOT: { id: candidate.id }, OR: [{ nameKey: candidate.nameKey }, { phoneKey: { startsWith: candidate.phoneKey.slice(0, 5) } }, { phoneKey: { endsWith: candidate.phoneKey.slice(5) } }] },
    take: 200,
  });
  for (const c of near) {
    const closePhone = differByOneDigit(c.phoneKey, candidate.phoneKey);
    const sameName = c.nameKey === candidate.nameKey;
    if (!closePhone && !sameName) continue;
    await signal(tx, ctx, {
      code: 'LOOKALIKE', severity: closePhone ? 'MEDIUM' : 'LOW', partnerId: partner.id, applicationId, key: `${candidate.id}:${c.id}`,
      evidence: `${candidate.code} and ${c.code}: ${[sameName && 'same name', closePhone && 'phone differs by one digit'].filter(Boolean).join(', ')}`,
    });
  }
}

// A person at TeamLink has looked the subject up in the main system.
export async function decideClaim(tx, ctx, claimId, { isNew, note }) {
  const claim = await tx.ownershipClaim.findUnique({ where: { id: claimId } });
  if (!claim) throw notFound();
  if (claim.status !== 'PENDING') throw conflict('This ownership was already decided.');
  if (!isNew && !note) throw bad('Say what you found in TeamLink.', 'note');
  await tx.ownershipClaim.update({ where: { id: claim.id }, data: { status: isNew ? 'ACTIVE' : 'REJECTED', decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: note } });
  if (!isNew && claim.subjectType === 'CANDIDATE') {
    const apps = await tx.application.findMany({ where: { candidateId: claim.subjectId, stage: 'NEW' } });
    for (const a of apps) await setStage(tx, ctx, a, 'REJECTED', 'Already known to TeamLink');
  }
  await audit(tx, ctx, isNew ? 'Ownership confirmed' : 'Ownership refused', 'OwnershipClaim', claim.id, note);
}

// ---- consent ---------------------------------------------------------------
export async function newConsentLink(tx, ctx, applicationId) {
  const app = await tx.application.findUnique({ where: { id: applicationId }, include: { candidate: true, requirement: true } });
  if (!app) throw notFound();
  if (['REJECTED', 'LEFT', 'JOINED'].includes(app.stage)) throw conflict('This application is past the consent step.');
  if (app.frozen) throw conflict(`This application is frozen: ${app.frozenReason}.`);
  if (await consentOf(tx, app.id) === 'GIVEN') throw conflict('The candidate has already agreed.');
  const token = randomToken();
  await tx.consentRequest.updateMany({ where: { applicationId, status: 'PENDING' }, data: { expiresAt: new Date() } });
  await tx.consentRequest.create({
    data: { applicationId, candidateId: app.candidateId, tokenHash: sha256(token), noticeVersion: policy.consentNoticeVersion, expiresAt: addDays(new Date(), policy.consentLinkDays), createdById: ctx.user.id },
  });
  await audit(tx, ctx, 'Consent link made', 'Application', app.id, app.code);
  const url = `${config.appUrl}/consent/${token}`;
  const message = `Hello ${app.candidate.name}, TeamLink would like your permission to use your details for the job "${app.requirement.title}". Please read and answer here: ${url}`;
  return { url, whatsapp: `https://wa.me/91${app.candidate.phoneKey}?text=${encodeURIComponent(message)}`, days: policy.consentLinkDays };
}

export async function consentOf(tx, applicationId) {
  const last = await tx.consentRequest.findFirst({ where: { applicationId, NOT: { status: 'PENDING' } }, orderBy: { respondedAt: 'desc' } });
  return last?.status ?? 'PENDING';
}

export async function findConsent(tx, token) {
  const c = await tx.consentRequest.findUnique({
    where: { tokenHash: sha256(String(token)) },
    include: { candidate: true, application: { include: { requirement: true, partner: true } } },
  });
  if (!c || (c.status === 'PENDING' && c.expiresAt <= new Date())) throw notFound('This link is not valid or has expired. Ask TeamLink for a new one.');
  return c;
}

// The same link lets the candidate change their mind later.
export async function answerConsent(tx, ctx, token, agree) {
  const c = await findConsent(tx, token);
  if (c.status === 'DENIED' || c.status === 'WITHDRAWN') throw conflict('You have already said no. TeamLink will not use your details for this job.');
  if (c.status === 'GIVEN' && agree) return 'GIVEN';
  const status = agree ? 'GIVEN' : c.status === 'GIVEN' ? 'WITHDRAWN' : 'DENIED';
  await tx.consentRequest.update({ where: { id: c.id }, data: { status, respondedAt: new Date(), ip: ctx.ip } });
  await audit(tx, ctx, `Consent ${status.toLowerCase()}`, 'Application', c.applicationId, c.application.code);
  const partnerId = c.application.partnerId;
  if (!agree) {
    await tx.application.update({ where: { id: c.applicationId }, data: { frozen: true, frozenReason: status === 'DENIED' ? 'Candidate did not agree' : 'Candidate withdrew consent' } });
  }
  if (status === 'DENIED') {
    await signal(tx, ctx, { code: 'CONSENT_DENIED', severity: 'HIGH', partnerId, applicationId: c.applicationId, key: c.applicationId, evidence: `${c.application.code}: the candidate refused` });
  }
  if (agree && ctx.ip && await tx.session.findFirst({ where: { ip: ctx.ip, user: { partnerId } } })) {
    await signal(tx, ctx, { code: 'CONSENT_SAME_NETWORK', severity: 'MEDIUM', partnerId, applicationId: c.applicationId, key: c.applicationId, evidence: `${c.application.code}: answered from ${ctx.ip}, which the partner also signs in from` });
  }
  return status;
}

// ---- stages ------------------------------------------------------------------
export const NEXT = {
  NEW: ['SCREENING', 'REJECTED'],
  SCREENING: ['INTERVIEW', 'REJECTED'],
  INTERVIEW: ['SELECTED', 'SCREENING', 'REJECTED'],
  SELECTED: ['REJECTED'], // joining has its own form, with proof
  JOINED: [],
  LEFT: [],
  REJECTED: [],
};

export async function setStage(tx, ctx, app, to, note, data = {}) {
  const updated = await tx.application.update({ where: { id: app.id }, data: { stage: to, ...data } });
  await tx.stageEvent.create({ data: { applicationId: app.id, from: app.stage, to, note, actorId: ctx.user?.id } });
  await audit(tx, ctx, `Stage: ${app.stage} to ${to}`, 'Application', app.id, `${app.code}${note ? `: ${note}` : ''}`);
  return updated;
}

async function readyToAdvance(tx, app) {
  if (app.frozen) throw conflict(`This application is frozen: ${app.frozenReason}.`);
  if (await consentOf(tx, app.id) !== 'GIVEN') throw conflict('The candidate has not agreed yet. Send them the consent link first.');
  // Only the first check needs a live claim. Ownership at that point decides the credit.
  const claim = await tx.ownershipClaim.findFirst({ where: { subjectType: 'CANDIDATE', subjectId: app.candidateId, partnerId: app.partnerId }, orderBy: { createdAt: 'desc' } });
  if (claim?.status === 'PENDING') throw conflict('Check TeamLink first, then confirm who owns this candidate.');
}

export async function moveStage(tx, ctx, applicationId, to, note) {
  const app = await tx.application.findUnique({ where: { id: applicationId } });
  if (!app) throw notFound();
  if (!NEXT[app.stage].includes(to)) throw conflict(`A ${app.stage.toLowerCase()} application cannot move to ${to.toLowerCase()}.`);
  if (to === 'REJECTED' && !note) throw bad('Say why.', 'note');
  if (to !== 'REJECTED') await readyToAdvance(tx, app);
  return setStage(tx, ctx, app, to, note);
}

export async function recordJoining(tx, ctx, applicationId, { joiningDate, offeredCtc }, proofRow) {
  const app = await tx.application.findUnique({ where: { id: applicationId } });
  if (!app) throw notFound();
  if (app.stage !== 'SELECTED') throw conflict('Only a selected candidate can be marked as joined.');
  await readyToAdvance(tx, app);
  const proof = await tx.storedFile.create({ data: proofRow });
  return setStage(tx, ctx, app, 'JOINED', `Joined ${joiningDate.toISOString().slice(0, 10)}`, { joiningDate, offeredCtc, joiningProofId: proof.id });
}

// ---- clients -------------------------------------------------------------------
export function clientMatches(tx, { companyName, gstin, domain, phone }) {
  const or = [{ nameKey: companyKey(companyName) }];
  if (gstin) or.push({ gstin });
  if (domainKey(domain)) or.push({ domain: domainKey(domain) });
  if (phoneKey(phone)) or.push({ phoneKey: phoneKey(phone) });
  return tx.client.findMany({ where: { OR: or } });
}

export async function acceptLead(tx, ctx, leadId, { clientId, note }) {
  const lead = await tx.clientLead.findUnique({ where: { id: leadId } });
  if (!lead) throw notFound();
  if (lead.status !== 'SUBMITTED') throw conflict('This client lead was already decided.');
  let client;
  if (clientId) {
    client = await tx.client.findUnique({ where: { id: clientId } });
    if (!client) throw notFound('Client not found.');
    if (await liveClaim(tx, 'CLIENT', client.id)) throw conflict('Another partner already owns this client.');
  } else {
    if (lead.gstin && await tx.client.findUnique({ where: { gstin: lead.gstin } })) throw conflict('A client with this GSTIN already exists. Reject this lead, or link it to that client.');
    client = await tx.client.create({
      data: { code: await nextCode(tx, 'client', 'CLI', 4), name: lead.companyName, nameKey: lead.nameKey, gstin: lead.gstin, domain: lead.domain, contactName: lead.contactName, phone: lead.phone, phoneKey: lead.phoneKey, email: lead.email, city: lead.city },
    });
  }
  await claimFor(tx, 'CLIENT', client.id, lead.partnerId, { status: 'ACTIVE', decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: note });
  await tx.clientLead.update({ where: { id: lead.id }, data: { status: 'ACCEPTED', clientId: client.id, reviewNote: note, reviewedById: ctx.user.id, reviewedAt: new Date() } });
  await audit(tx, ctx, 'Client lead accepted', 'ClientLead', lead.id, `${lead.code} is now ${client.code}`);
  return client;
}

// ---- disputes --------------------------------------------------------------------
export async function resolveDispute(tx, ctx, disputeId, { uphold, resolution }) {
  const d = await tx.dispute.findUnique({ where: { id: disputeId }, include: { claim: true } });
  if (!d) throw notFound();
  if (d.status !== 'OPEN') throw conflict('This dispute was already decided.');
  if (uphold) {
    if (!d.claim || !LIVE.includes(d.claim.status)) throw conflict('There is no live ownership to transfer. Reject the dispute with an explanation.');
    const { subjectType, subjectId } = d.claim;
    const apps = await tx.application.findMany({
      where: subjectType === 'CANDIDATE' ? { candidateId: subjectId } : { requirement: { clientId: subjectId } }, include: { invoice: true },
    });
    if (subjectType === 'CANDIDATE') {
      if (apps.some((a) => a.invoice)) throw conflict('Commission already exists for this candidate, so ownership can no longer move.');
      await tx.application.updateMany({ where: { id: { in: apps.map((a) => a.id) } }, data: { partnerId: d.partnerId } });
    }
    await tx.ownershipClaim.update({ where: { id: d.claim.id }, data: { status: 'REVOKED', decisionNote: `Moved by dispute ${d.code}` } });
    await claimFor(tx, subjectType, subjectId, d.partnerId, { status: d.claim.status, decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: `Dispute ${d.code}` });
  }
  await tx.dispute.update({ where: { id: d.id }, data: { status: uphold ? 'UPHELD' : 'REJECTED', resolution, resolvedById: ctx.user.id, resolvedAt: new Date() } });
  await audit(tx, ctx, uphold ? 'Dispute upheld, ownership moved' : 'Dispute rejected', 'Dispute', d.id, `${d.code}: ${resolution}`);
}

