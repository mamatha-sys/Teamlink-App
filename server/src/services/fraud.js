import { policy } from '../config.js';
import { nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { today, addDays } from '../lib/dates.js';

// [title, points]. The points are the ones proposed in V2 section 10.2.
export const SIGNALS = {
  SELF_REFERRAL: ['Partner referred themselves', 35],
  SAME_DEVICE_CONSENT: ["Consent given from the partner's own device or network", 35],
  STAFF_ACCOUNT: ["Bank account belongs to an employee", 40],
  STAFF_CONTACT: ['Shares contact details with an employee or their relative', 40],
  SHARED_BANK: ['Bank account already used by another partner', 35],
  SHARED_DEVICE: ['Two partners use one device', 35],
  BANK_CHANGED: ['Bank account changed', 35],
  CONSENT_DENIED: ['Candidate says they did not agree', 50],
  CALL_DENIED: ['Candidate does not know this partner', 50],
  CLIENT_PERSON: ['Partner is connected to the client', 35],
  EARLY_LEAVERS: ['Several people left inside the replacement period', 20],
  ALREADY_KNOWN: ['Sent someone TeamLink already knew', 10],
  LOOKALIKE: ['Looks like an existing candidate', 10],
  TOO_MANY: ['Unusually many referrals in one day', 10],
};

const counted = (partnerId) => ({
  partnerId, createdAt: { gt: addDays(new Date(), -policy.scoreDays) }, OR: [{ caseId: null }, { case: { status: { not: 'CLEARED' } } }],
});

export async function riskOf(tx, partnerId) {
  const rows = await tx.fraudSignal.findMany({ where: counted(partnerId) });
  const score = rows.reduce((n, s) => n + s.points, 0);
  const red = score >= policy.redScore || rows.filter((s) => s.points >= policy.strongSignal).length >= 2;
  return { score, level: red ? 'RED' : score >= policy.amberScore ? 'AMBER' : 'GREEN' };
}

// Records a signal once. One signal alone never punishes anyone; a red score opens a
// case, and an open case holds that partner's payments until a person decides.
export async function signal(tx, ctx, { code, partnerId = null, submissionId, evidence, key }) {
  const [title, points] = SIGNALS[code];
  const dedupeKey = `${code}:${partnerId}:${key}`;
  if (await tx.fraudSignal.findUnique({ where: { dedupeKey } })) return;
  let open = partnerId && await tx.fraudCase.findFirst({ where: { partnerId, status: 'OPEN' } });
  await tx.fraudSignal.create({ data: { code, points, partnerId, submissionId, evidence, dedupeKey, caseId: open?.id } });
  const checks = { actorName: 'Fraud checks', ip: ctx.ip };
  await audit(tx, checks, `Signal: ${title}`, 'Partner', partnerId, evidence);
  if (open || !partnerId || (await riskOf(tx, partnerId)).level !== 'RED') return;
  open = await tx.fraudCase.create({ data: { code: await nextCode(tx, 'case', 'FC', 4), partnerId } });
  await tx.fraudSignal.updateMany({ where: { partnerId, caseId: null }, data: { caseId: open.id } });
  await audit(tx, checks, 'Fraud case opened', 'FraudCase', open.id, `${open.code}: payments to this partner are on hold`);
}

// Employees, people who left in the last 12 months, and declared relatives.
export async function staffMatch(tx, { phoneKey, email, accountHash }) {
  const stillCounts = { OR: [{ disabledAt: null }, { disabledAt: { gt: addDays(new Date(), -365) } }] };
  const who = [phoneKey && { phoneKey }, email && { email }, accountHash && { bankHash: accountHash }].filter(Boolean);
  const user = await tx.user.findFirst({ where: { partnerId: null, AND: [stillCounts, { OR: who }] } });
  if (user) return `employee ${user.name}`;
  const relative = phoneKey && await tx.staffRelative.findFirst({ where: { phoneKey, user: stillCounts }, include: { user: true } });
  return relative ? `${relative.relation} of employee ${relative.user.name}` : null;
}

// Returns why this account cannot be used, or null. The caller saves the alert, then refuses.
export async function bankProblem(tx, ctx, partner, { accountHash, last4 }) {
  const staff = await staffMatch(tx, { accountHash });
  if (staff) {
    await signal(tx, ctx, { code: 'STAFF_ACCOUNT', partnerId: partner.id, key: accountHash.slice(0, 16), evidence: `Account ending ${last4} belongs to ${staff}` });
    return 'staff';
  }
  const other = await tx.partnerBankAccount.findFirst({ where: { accountHash, NOT: { partnerId: partner.id } }, include: { partner: true } });
  if (!other) return null;
  const key = [partner.id, other.partnerId].sort().join(':');
  for (const id of [partner.id, other.partnerId]) {
    await signal(tx, ctx, { code: 'SHARED_BANK', partnerId: id, key, evidence: `Account ending ${last4}: ${partner.code} tried to use the account of ${other.partner.code}` });
  }
  return 'partner';
}

export async function checkDevice(tx, ctx, partner, deviceId) {
  if (!deviceId) return;
  const other = await tx.session.findFirst({ where: { deviceId, user: { partnerId: { not: null }, NOT: { partnerId: partner.id } } }, include: { user: { include: { partner: true } } } });
  if (!other) return;
  const key = [partner.id, other.user.partnerId].sort().join(':');
  for (const id of [partner.id, other.user.partnerId]) await signal(tx, ctx, { code: 'SHARED_DEVICE', partnerId: id, key, evidence: `${partner.code} and ${other.user.partner.code} signed in on one device` });
}

export const notify = (tx, ctx, partnerId, text) => tx.partnerNotice.create({
  data: { partnerId, text, replyBy: addDays(today(), policy.noticeReplyDays), createdById: ctx.user?.id },
});
