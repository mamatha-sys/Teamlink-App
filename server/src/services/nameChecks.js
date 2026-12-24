// The name on the PAN, the name at the bank and the partner's own name must be one person (R-02, R-29).
// A check never activates anyone: the Super Admin approves the account and the partner.
import { config } from '../config.js';
import { audit } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';
import { compareNames } from '../lib/names.js';
import { notify } from './fraud.js';

const RESULT = { SAME: 'name matches', CLOSE: 'name matches except initials', DIFFERENT: 'name does not match', INVALID: 'not valid', FAILED: 'lookup failed' };
const PASSED = ['SAME', 'CLOSE'];
const latest = (tx, subjectId, where = {}) => tx.nameCheck.findFirst({ where: { subjectId, ...where }, orderBy: { createdAt: 'desc' } });

function compareAll(name, others) {
  const results = others.filter(Boolean).map((o) => compareNames(name, o));
  return ['DIFFERENT', 'CLOSE'].find((r) => results.includes(r)) ?? 'SAME';
}

// Typing the name is the way round a lookup service that is missing or not answering, never round its answer.
async function mayType(tx, subjectId) {
  if (config.nameLookup && (await latest(tx, subjectId))?.result !== 'FAILED') throw conflict('Use the lookup service first. Type the name only when it does not answer.');
}

const record = (tx, ctx, data) => tx.nameCheck.create({ data: { ...data, createdById: ctx.user.id } });
const say = (answer, result) => [RESULT[result], answer.name && `"${answer.name}"`, answer.reason, answer.reference && `ref ${answer.reference}`, answer.typed && 'typed by hand'].filter(Boolean).join(', ');

export async function panToCheck(tx, partnerId, { typed = false } = {}) {
  const p = await tx.partner.findUnique({ where: { id: partnerId } });
  if (!p) throw notFound();
  if (!p.panHash) throw conflict('The partner has not entered their PAN yet.');
  if (p.panCheckedAt) throw conflict('This PAN was already checked.');
  if (typed) await mayType(tx, p.panHash);
  return p;
}

// answer: { status: FOUND | INVALID | FAILED, name, reference, reason, typed }
export async function savePanCheck(tx, ctx, partnerId, answer, askedHash) {
  const p = await panToCheck(tx, partnerId, answer);
  if (askedHash && askedHash !== p.panHash) throw conflict('The partner changed their PAN just now. Check it again.');
  let result = answer.status;
  if (result === 'FOUND') {
    const banks = await tx.partnerBankAccount.findMany({ where: { partnerId, forNominee: false, status: { in: ['CHECKED', 'VERIFIED'] } } });
    result = compareAll(answer.name, [p.name, ...banks.map((b) => b.nameAtBank)]);
  }
  if (answer.typed && result === 'DIFFERENT') throw conflict(`The PAN belongs to "${answer.name}". That is not the name "${p.name}" or the name at the bank. Verification fails.`, { field: 'nameOnPan' });
  await record(tx, ctx, { partnerId, kind: 'PAN', subjectId: p.panHash, result, name: answer.name, reference: answer.reference, typed: !!answer.typed });
  if (PASSED.includes(result)) await tx.partner.update({ where: { id: p.id }, data: { panCheckedAt: new Date(), panCheckedById: ctx.user.id } });
  await audit(tx, ctx, 'PAN checked', 'Partner', p.id, `${p.code}: ${say(answer, result)}`);
  return result;
}

export async function accountToCheck(tx, accountId, { typed = false } = {}) {
  const b = await tx.partnerBankAccount.findUnique({ where: { id: accountId }, include: { partner: true } });
  if (!b) throw notFound();
  if (b.status !== 'PENDING') throw conflict('This bank account was already checked.');
  if (typed) await mayType(tx, b.id);
  return b;
}

export async function saveAccountCheck(tx, ctx, accountId, answer) {
  const b = await accountToCheck(tx, accountId, answer);
  let result = answer.status;
  if (result === 'FOUND') {
    const onPan = b.partner.panHash && await latest(tx, b.partner.panHash, { partnerId: b.partnerId, result: { in: PASSED } });
    result = compareAll(answer.name, b.forNominee ? [b.partner.nomineeName ?? '?'] : [b.partner.name, onPan?.name]);
  }
  await record(tx, ctx, { partnerId: b.partnerId, kind: 'BANK', subjectId: b.id, result, name: answer.name, reference: answer.reference, typed: !!answer.typed });
  if (result !== 'FAILED') await tx.partnerBankAccount.update({ where: { id: b.id }, data: { status: PASSED.includes(result) ? 'CHECKED' : 'REJECTED', nameAtBank: answer.name, checkedById: ctx.user.id, checkedAt: new Date() } });
  await audit(tx, ctx, 'Bank account checked', 'Partner', b.partnerId, `${b.partner.code}, ending ${b.last4}: ${say(answer, result)}`);
  if (result === 'DIFFERENT' && !b.forNominee) await notify(tx, ctx, b.partnerId, `Your bank account ending ${b.last4} was refused, because the name on it is not your own. Add an account in your own name.`);
  if (result === 'INVALID' && !b.forNominee) await notify(tx, ctx, b.partnerId, `Your bank account ending ${b.last4} was refused, because the bank could not accept a payment to it. Check the number and IFSC, then add it again.`);
  return result;
}
