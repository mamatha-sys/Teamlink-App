// Who is credited when more than one joining is involved: R-20, R-21 and R-26.
import { policy } from '../config.js';
import { addDays, ymd } from '../lib/dates.js';
import { domainKey, nameKey } from '../lib/normalize.js';

const indianDay = (time) => new Date(ymd(new Date(time.getTime() + 330 * 60_000)));

// R-21: TeamLink placed the person itself. The first recruiter whose own referral was shortlisted
// by a client in the 90 days before the joining earns 25% of the fee collected. Nobody chooses this.
export async function forwardCredit(tx, { candidateId, requirement: { client } }, joiningDate) {
  const sent = await tx.application.findMany({
    where: { candidateId, forwarded: false, partner: { role: 'FR' } }, orderBy: { createdAt: 'asc' },
    include: { partner: true, events: { where: { to: 'INTERVIEW' }, orderBy: { createdAt: 'asc' }, take: 1 } },
  });
  const none = (reason) => ({ bp: 0, partner: null, reason });
  if (!sent.length) return none('No freelance recruiter sent this person');
  const shortlisted = sent.filter((a) => a.events.length && indianDay(a.events[0].createdAt) <= joiningDate);
  if (!shortlisted.length) return none("No client had shortlisted the recruiter's referral");
  const inTime = shortlisted.filter((a) => addDays(indianDay(a.events[0].createdAt), policy.forwardDays) >= joiningDate);
  if (!inTime.length) return none(`The recruiter's referral was shortlisted more than ${policy.forwardDays} days before the joining`);
  const first = inTime.find(({ partner: p }) => p.phoneKey !== client.phoneKey && !(client.domain && domainKey(p.email.split('@')[1]) === client.domain));
  if (!first) return none('The recruiter is connected to this client');
  return { bp: policy.forwardBp, partner: first.partner, reason: null, application: first.code, shortlistedOn: indianDay(first.events[0].createdAt) };
}

// R-26: a joining that would pay a second commission on one position within six months.
// The position is the same job, or the same job title at the same client. It is a second commission when
// the earlier person has left, or when earlier joinings already filled every opening of the job.
// An early exit paid nothing, so it does not count. Returns application id => the earlier joining.
export async function needPositionReview(tx, apps) {
  const open = new Map(apps.filter((a) => a.joiningDate && !a.positionReview).map((a) => [a.id, a]));
  const found = new Map();
  if (!open.size) return found;
  const all = await tx.application.findMany({
    where: { NOT: { joiningDate: null }, requirement: { clientId: { in: [...new Set([...open.values()].map((a) => a.requirement.clientId))] } } }, include: { requirement: true, candidate: true }, orderBy: [{ joiningDate: 'asc' }, { createdAt: 'asc' }],
  });
  const paying = (b) => (b.referralBp > 0 || b.capBp > 0) && b.positionReview !== 'REJECTED' && !(b.stage === 'LEFT' && b.leftOn < b.guaranteeEnd);
  const position = (b) => `${b.requirement.clientId}:${nameKey(b.requirement.title)}`;
  for (const [i, a] of all.entries()) {
    if (!open.has(a.id) || !paying(a)) continue;
    const before = all.slice(0, i).filter((b) => b.joiningDate >= addDays(a.joiningDate, -policy.positionReviewDays) && paying(b));
    const sameJob = before.filter((b) => b.requirementId === a.requirementId);
    const earlier = before.find((b) => b.leftOn && b.leftOn <= a.joiningDate && (b.requirementId === a.requirementId || position(b) === position(a)))
      ?? (sameJob.length >= a.requirement.openings ? sameJob.at(-1) : null);
    if (earlier) found.set(a.id, earlier);
  }
  return found;
}
