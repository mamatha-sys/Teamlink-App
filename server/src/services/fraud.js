import { nextCode } from '../db.js';
import { audit } from '../lib/audit.js';

export const SIGNALS = {
  SELF_REFERRAL: 'Partner referred themselves',
  STAFF_ACCOUNT: "Paid into an employee's bank account",
  STAFF_CONTACT: 'Partner shares contact details with an employee',
  SHARED_BANK: 'Two partners use one bank account',
  LOOKALIKE: 'Looks like an existing candidate',
  CONSENT_DENIED: 'Candidate says they did not agree',
  CONSENT_SAME_NETWORK: "Consent given from the partner's own network",
  EARLY_LEAVERS: 'Several people left inside the guarantee',
  TOO_MANY: 'Unusually many referrals in one day',
};

// Records a signal once. A HIGH signal, or a second MEDIUM one, opens a case,
// and an open case stops every payout to that partner.
export async function signal(tx, ctx, { code, severity, partnerId, applicationId, evidence, key }) {
  const dedupeKey = `${code}:${partnerId}:${key}`;
  if (await tx.fraudSignal.findUnique({ where: { dedupeKey } })) return;
  let open = await tx.fraudCase.findFirst({ where: { partnerId, status: 'OPEN' } });
  const row = await tx.fraudSignal.create({ data: { code, severity, partnerId, applicationId, evidence, dedupeKey, caseId: open?.id } });
  await audit(tx, { actorName: 'Fraud checks', ip: ctx.ip }, `Signal: ${SIGNALS[code]}`, 'Partner', partnerId, evidence);
  if (open) return;
  const loose = await tx.fraudSignal.findMany({ where: { partnerId, caseId: null, severity: { in: ['MEDIUM', 'HIGH'] } } });
  if (severity !== 'HIGH' && loose.length < 2) return;
  if (severity === 'LOW') return;
  open = await tx.fraudCase.create({ data: { code: await nextCode(tx, 'case', 'FC', 4), partnerId } });
  await tx.fraudSignal.updateMany({ where: { id: { in: [row.id, ...loose.map((s) => s.id)] } }, data: { caseId: open.id } });
  await audit(tx, { actorName: 'Fraud checks', ip: ctx.ip }, 'Fraud case opened', 'FraudCase', open.id, `${open.code}: payouts to this partner are on hold`);
}

export async function checkPartnerContact(tx, ctx, partner) {
  const staff = await tx.user.findFirst({ where: { partnerId: null, OR: [{ phoneKey: partner.phoneKey }, { email: partner.email }] } });
  if (staff) await signal(tx, ctx, { code: 'STAFF_CONTACT', severity: 'HIGH', partnerId: partner.id, key: staff.id, evidence: `Same phone or email as ${staff.name}` });
}

export async function checkBankAccount(tx, ctx, partner, account) {
  const staff = await tx.user.findFirst({ where: { partnerId: null, bankHash: account.accountHash } });
  if (staff) await signal(tx, ctx, { code: 'STAFF_ACCOUNT', severity: 'HIGH', partnerId: partner.id, key: account.id, evidence: `Account ending ${account.last4} is the salary account of ${staff.name}` });
  const others = await tx.partnerBankAccount.findMany({
    where: { accountHash: account.accountHash, NOT: { partnerId: partner.id } }, distinct: ['partnerId'], include: { partner: true },
  });
  for (const o of others) {
    const evidence = `Account ending ${account.last4} is used by ${partner.code} and ${o.partner.code}`;
    const key = [partner.id, o.partnerId].sort().join(':');
    await signal(tx, ctx, { code: 'SHARED_BANK', severity: 'HIGH', partnerId: partner.id, key, evidence });
    await signal(tx, ctx, { code: 'SHARED_BANK', severity: 'HIGH', partnerId: o.partnerId, key, evidence });
  }
}
