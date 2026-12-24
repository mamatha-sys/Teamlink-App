// Who makes the TeamLink call (section 10.1, gate 3). The system picks a recruiter at
// random, so staff and partners cannot arrange who checks a candidate.
import { randomInt } from 'node:crypto';
import { policy } from '../config.js';
import { audit } from '../lib/audit.js';
import { later } from '../lib/dates.js';
import { bad, forbidden } from '../lib/errors.js';

const HOUR = 3_600_000;
const SYSTEM = {}; // the audit log shows "System", not the person whose click led here
const RECRUITERS = { role: 'RECRUITER', status: 'ACTIVE' };
export const openCall = (extra = {}) => ({ endedAt: null, ...extra });

// The recruiter who did the most for this partner so far: links, stages and calls. A tie names nobody.
async function handlesMost(tx, partnerId) {
  const [row, next] = await tx.$queryRaw`
    SELECT "userId", count(*) AS n FROM (
      SELECT e."actorId" AS "userId" FROM "StageEvent" e JOIN "Application" a ON a.id = e."applicationId" WHERE a."partnerId" = ${partnerId}
      UNION ALL SELECT c."createdById" FROM "ConsentRequest" c JOIN "Submission" s ON s.id = c."submissionId" WHERE s."partnerId" = ${partnerId}
      UNION ALL SELECT k."recordedById" FROM "CandidateCall" k JOIN "OwnershipClaim" o ON o.id = k."claimId" WHERE o."partnerId" = ${partnerId}
    ) work JOIN "User" u ON u.id = work."userId" WHERE u.role = 'RECRUITER' AND u.status = 'ACTIVE' GROUP BY 1 ORDER BY 2 DESC LIMIT 2`;
  return row && row.n !== next?.n ? row.userId : null;
}

// Gives the call to a random active recruiter. Without one it stays unassigned until there is.
export async function assignCall(tx, claim, dueAt = new Date(Date.now() + policy.callHours * HOUR), previous = null) {
  const active = await tx.user.findMany({ where: RECRUITERS, select: { id: true, name: true } });
  const without = (list, userId) => (list.some((u) => u.id !== userId) ? list.filter((u) => u.id !== userId) : list);
  const choices = without(without(active, previous?.recruiterId), await handlesMost(tx, claim.partnerId));
  if (!choices.length) return;
  const picked = choices[randomInt(choices.length)];
  if (picked.id === previous?.recruiterId) return; // the only recruiter keeps the call, shown as late
  const why = previous && (active.some((u) => u.id === previous.recruiterId) ? 'LATE' : 'INACTIVE');
  if (previous) await tx.candidateCall.update({ where: { id: previous.id }, data: { endedAt: new Date(), endReason: why } });
  await tx.candidateCall.create({ data: { claimId: claim.id, recruiterId: picked.id, assignedAt: new Date(), dueAt } });
  await audit(tx, SYSTEM, previous ? 'Call given to another recruiter' : 'Call assigned', 'OwnershipClaim', claim.id, `${picked.name}, chosen at random${previous ? `: ${why === 'LATE' ? 'the call was late' : 'the first recruiter is no longer active'}` : ''}`);
}

// Moves calls that are late, or whose recruiter has left, and assigns any that have nobody.
export async function assignCalls(tx) {
  const now = new Date();
  const active = (await tx.user.findMany({ where: RECRUITERS, select: { id: true } })).map((u) => u.id);
  const claims = await tx.ownershipClaim.findMany({
    where: { status: 'PENDING', subjectType: 'CANDIDATE', OR: [{ calls: { none: openCall() } }, { calls: { some: openCall({ OR: [{ dueAt: { lte: now } }, { recruiterId: { notIn: active } }] }) } }] },
    include: { calls: { where: openCall() } },
  });
  for (const c of claims) {
    const first = c.calls[0]?.dueAt ?? new Date(c.createdAt.getTime() + policy.callHours * HOUR);
    await assignCall(tx, c, later(first, new Date(now.getTime() + policy.callAgainHours * HOUR)), c.calls[0]);
  }
}

// Only the chosen recruiter records the call. A Super Admin may step in, with a written reason.
export async function closeCall(tx, ctx, claim, result, reason) {
  const call = await tx.candidateCall.findFirst({ where: openCall({ claimId: claim.id }) });
  const mine = call?.recruiterId === ctx.user.id;
  if (!mine && ctx.user.role !== 'SUPER_ADMIN') throw forbidden('This call is assigned to another recruiter.');
  if (!mine && !reason) throw bad('Say why you are recording this call yourself.', 'reason');
  if (call) await tx.candidateCall.update({ where: { id: call.id }, data: { endedAt: new Date(), endReason: 'RECORDED', result, recordedById: ctx.user.id, overrideReason: mine ? null : reason } });
  return mine ? '' : `Recorded by a Super Admin instead of the assigned recruiter: ${reason}. `;
}
