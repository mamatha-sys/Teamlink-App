// TeamLink puts a candidate it already has forward to another client's job (R-21), and the
// Super Admin's review of a second commission on one position (R-26).
import { policy } from '../config.js';
import { nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { addDays, today } from '../lib/dates.js';
import { conflict, notFound } from '../lib/errors.js';
import { rupees } from '../lib/money.js';
import { forwardCredit, needPositionReview } from './credit.js';
import { rewardedElsewhere } from './rewards.js';
import { pullFromRuns } from './money.js';
import { currentAgreement } from './referrals.js';

// Referrals and applications always name a sender. For TeamLink's own proposals it is this row:
// it has no login, is never active, never earns, and is left out of the partner lists.
export const TEAMLINK = 'TEAMLINK';
const teamlink = async (tx) => await tx.partner.findUnique({ where: { code: TEAMLINK } }) ?? tx.partner.create({
  data: {
    code: TEAMLINK, role: 'CORP', name: 'TeamLink', phone: '-', phoneKey: TEAMLINK, email: '-', emailKey: TEAMLINK, dob: new Date(0), tdsBp: 0, referralCode: TEAMLINK,
    status: 'REJECTED', statusNote: 'Not a partner. Used for candidates TeamLink puts forward itself.', termsVersion: '-', termsAt: new Date(), declaredAt: new Date(),
  },
});

const IN_PROGRESS = ['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'];
const loadApp = async (tx, id) => {
  const a = await tx.application.findUnique({ where: { id }, include: { candidate: true, partner: true, requirement: { include: { client: true } } } });
  if (!a) throw notFound();
  return a;
};

// Why this person cannot be put forward at all, or null.
async function blocked(tx, candidateId) {
  if (await tx.application.findFirst({ where: { candidateId, stage: 'JOINED' } })) return 'This person is working for a client. Record that they left first.';
  if (await tx.ownershipClaim.findFirst({ where: { subjectType: 'CANDIDATE', subjectId: candidateId, status: 'PENDING' } })) return 'Call the candidate and record the answer first.';
  return null;
}

// Open jobs at clients no partner has sent this person to. There, the partner's own referral counts.
export async function jobsFor(tx, candidateId) {
  const apps = await tx.application.findMany({ where: { candidateId }, include: { requirement: true } });
  const sent = apps.filter((a) => !a.forwarded && (IN_PROGRESS.includes(a.stage) || a.createdAt > addDays(new Date(), -policy.ownershipDays)));
  const waiting = await tx.submission.findMany({ where: { candidateId, forwarded: true, outcome: 'WAITING' } });
  return tx.requirement.findMany({
    where: { status: 'OPEN', clientId: { notIn: sent.map((a) => a.requirement.clientId) }, id: { notIn: [...apps, ...waiting].map((x) => x.requirementId) }, client: { agreements: { some: { status: 'APPROVED' } } } },
    include: { client: true }, orderBy: { createdAt: 'desc' },
  });
}

// Makes a referral that waits for the candidate's yes, like any other. Consent to one client is not consent to the next.
export async function putForward(tx, ctx, applicationId, { jobId, note }) {
  const from = await loadApp(tx, applicationId);
  const { candidate: c } = from;
  const why = await blocked(tx, c.id);
  if (why) throw conflict(why);
  const job = (await jobsFor(tx, c.id)).find((j) => j.id === jobId);
  if (!job) throw conflict('Choose an open job at a client that no partner has sent this person to.', { field: 'jobId' });
  const agreement = await currentAgreement(tx, job.clientId);
  const s = await tx.submission.create({
    data: {
      code: await nextCode(tx, 'submission', 'REF'), partnerId: (await teamlink(tx)).id, requirementId: job.id, candidateId: c.id, forwarded: true, outcome: 'WAITING', note, resumeId: from.resumeId,
      name: c.name, nameKey: c.nameKey, dob: c.dob, phone: c.phone, phoneKey: c.phoneKey, email: c.email, emailKey: c.emailKey, city: c.city, experience: c.experience, councilNo: c.councilNo,
      agreementId: agreement.id, shareBp: 0, replacementDays: agreement.replacementDays, estimate: 0, termsVersion: policy.partnerTermsVersion, acceptedAt: new Date(), ip: ctx.ip,
    },
  });
  await audit(tx, ctx, 'Candidate put forward to another client', 'Submission', s.id, `${s.code}: ${c.code} for ${job.code}, from ${from.code}. ${note}`);
  return s;
}

// What the candidate's screen shows: whether they can be put forward, and what the system decided.
export async function forwardView(tx, applicationId) {
  const a = await loadApp(tx, applicationId);
  const out = { forwarded: a.forwarded, credit: null, blocked: await blocked(tx, a.candidateId), jobs: [] };
  if (!out.blocked) out.jobs = (await jobsFor(tx, a.candidateId)).map((j) => ({ id: j.id, title: j.title, client: j.client.name }));
  if (a.joiningDate ? !a.forwarded && !a.noReferralReason : !a.forwarded) return out;
  let { referralBp: bp, noReferralReason: reason } = a;
  let partner = a.creditPartnerId && await tx.partner.findUnique({ where: { id: a.creditPartnerId } });
  if (!a.joiningDate) {
    ({ bp, reason, partner } = await forwardCredit(tx, a, today()));
    const rewarded = bp > 0 && await rewardedElsewhere(tx, a, today());
    if (rewarded) { bp = 0; reason = `Already rewarded for ${rewarded.code} within 12 months`; }
  }
  out.credit = { decided: !!a.joiningDate, bp, reason, partner: bp > 0 && partner ? { name: partner.name, code: partner.code } : null };
  return out;
}

// ---- a second commission on one position ---------------------------------------------------
export async function positionReviews(tx, userId) {
  const joined = await tx.application.findMany({ where: { NOT: { joiningDate: null }, positionReview: null }, include: { candidate: true, partner: true, requirement: { include: { client: true } }, entries: true, events: { where: { to: 'JOINED' } } } });
  const need = await needPositionReview(tx, joined);
  return joined.filter((a) => need.has(a.id)).map((a) => {
    const b = need.get(a.id);
    return {
      id: a.id, code: a.code, candidate: a.candidate.name, joiningDate: a.joiningDate, job: a.requirement.title, client: a.requirement.client.name, commission: a.entries.reduce((n, e) => n + e.amount, 0),
      earlier: { code: b.code, candidate: b.candidate.name, joiningDate: b.joiningDate, leftOn: b.leftOn }, mine: a.events.some((e) => e.actorId === userId),
    };
  });
}

export async function decidePosition(tx, ctx, applicationId, { approve, note }) {
  const a = await tx.application.findUnique({ where: { id: applicationId }, include: { requirement: true, entries: { include: { lines: { where: { active: true }, include: { payout: true } } } }, events: { where: { to: 'JOINED' } } } });
  if (!a) throw notFound();
  if (!(await needPositionReview(tx, [a])).has(a.id)) throw conflict('This joining does not need a review.');
  if (a.events.some((e) => e.actorId === ctx.user.id)) throw conflict('You recorded this joining, so another Super Admin must decide.');
  if (!approve && a.entries.some((e) => e.lines.some((l) => l.payout.status === 'PAID'))) throw conflict('Part of this commission is already paid, so it can no longer be refused here.');
  await tx.application.update({ where: { id: a.id }, data: { positionReview: approve ? 'APPROVED' : 'REJECTED', positionReviewNote: note, positionReviewById: ctx.user.id, positionReviewAt: new Date() } });
  await audit(tx, ctx, approve ? 'Second commission on one position allowed' : 'Second commission on one position refused', 'Application', a.id, `${a.code}: ${note}`);
  if (approve) return;
  await pullFromRuns(tx, ctx, { applicationId: a.id }, `${a.code}: second commission refused`);
  for (const [key, rows] of Map.groupBy(a.entries, (e) => `${e.partnerId}:${e.kind}:${e.bucket}`)) {
    const amount = rows.reduce((n, e) => n + e.amount, 0);
    if (amount <= 0) continue;
    const { partnerId, kind, bucket, holdUntil } = rows[0];
    await tx.commissionEntry.create({ data: { applicationId: a.id, partnerId, kind, bucket, type: 'REVERSAL', amount: -amount, holdUntil, idempotencyKey: `position:${a.id}:${key}`, note: 'Second commission on one position', createdById: ctx.user.id } });
    await audit(tx, ctx, 'Commission reversed', 'Application', a.id, `${a.code}: ${rupees(amount)}`);
  }
}
