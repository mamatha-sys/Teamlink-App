import { policy } from '../config.js';
import { addDays } from '../lib/dates.js';

// Another joining of the same person, within 12 months, that a referral was (and still is) paid for (R-20).
// Checked at the joining and again when money arrives, because the older joining may be paid later.
export async function rewardedElsewhere(tx, app, joiningDate) {
  const others = await tx.application.findMany({
    where: { candidateId: app.candidateId, NOT: { id: app.id }, joiningDate: { gt: addDays(joiningDate, -policy.rewardOnceDays), lt: addDays(joiningDate, policy.rewardOnceDays) } },
    include: { entries: { where: { kind: 'REFERRAL' } } },
  });
  return others.find((o) => o.entries.reduce((n, e) => n + e.amount, 0) > 0) ?? null;
}
