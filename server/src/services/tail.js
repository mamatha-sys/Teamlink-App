// What a client partner still earns after the agreement ended (R-13). The ending itself is in endings.js.
import { policy } from '../config.js';
import { addDays, addMonths } from '../lib/dates.js';
import { headId, inGroup } from './client-groups.js';

// The last joining date that still earns, or null when nothing more is earned.
export function tailEnd({ kind, endedOn, clockStart, plan }) {
  if (kind === 'DEATH') return addDays(addMonths(endedOn, policy.nomineeMonths), -1);
  if (kind !== 'NO_CAUSE') return null;
  const ends = [addMonths(endedOn, policy.tailMonths)];
  if (plan === 'STEP') ends.push(addMonths(clockStart, policy.scheduleMonths));
  const until = addDays(new Date(Math.min(...ends)), -1);
  return until > endedOn ? until : null;
}

// The ended ownership that covers this joining date: joined before the end, or in the months after it.
export async function endedClaim(tx, clientId, on) {
  const head = await headId(tx, clientId);
  const claim = await tx.ownershipClaim.findFirst({
    where: { subjectType: 'CLIENT', subjectId: head, OR: [{ endedOn: { gte: on } }, { tailUntil: { gte: on } }] }, include: { partner: true }, orderBy: { endedOn: 'asc' },
  });
  if (!claim || claim.endsAt >= on) return claim;
  // 12 months without an invoice ends the ownership here too (R-09).
  return await tx.clientInvoice.findFirst({ where: { client: inGroup(head), invoiceDate: { gte: addDays(on, -policy.clientIdleDays), lte: on } } }) ? claim : null;
}

// After an ending with cause, or by the partner's own choice, money that arrives later earns nothing.
export async function commissionStop(tx, partnerId) {
  if (!partnerId) return null;
  const e = await tx.partnerEnding.findFirst({ where: { partnerId, status: 'APPROVED', kind: { in: ['CAUSE', 'PARTNER_LEFT'] } } });
  return e?.endedOn ?? null;
}

// Who is paid, and what the ending itself puts on hold.
export async function endingState(tx, partner) {
  const e = await tx.partnerEnding.findFirst({ where: { partnerId: partner.id, status: { not: 'REJECTED' } } });
  const holds = [];
  if (!e) return { forNominee: false, holds };
  const died = e.kind === 'DEATH';
  if (died && e.status === 'DRAFT') holds.push('Reported as deceased, waiting for approval');
  if (died && !partner.nomineeName) holds.push('No nominee was recorded');
  if (died && partner.nomineeOn > e.endedOn) holds.push('The nominee was saved after the date of death');
  if (e.status === 'APPROVED' && await tx.fraudCase.findFirst({ where: { partnerId: partner.id, status: 'CONFIRMED', decidedAt: { gt: e.decidedAt } } })) holds.push('Fraud was confirmed after the agreement ended');
  return { forNominee: died && e.status === 'APPROVED', holds };
}
