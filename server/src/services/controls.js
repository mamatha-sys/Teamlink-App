// Controls from V2 section 10.6: test records, and the file the bank really got.
import { audit } from '../lib/audit.js';
import { sha256 } from '../lib/crypto.js';
import { conflict, notFound } from '../lib/errors.js';
import { approvedFile, pullFromRuns } from './money.js';

// ---- test records ----------------------------------------------------------------------
const TESTABLE = {
  partners: ['partner', 'Partner', (id) => ({ partnerId: id })],
  clients: ['client', 'Client', (id) => ({ application: { requirement: { clientId: id } } })],
  candidates: ['candidate', 'Candidate', (id) => ({ application: { candidateId: id } })],
};
export async function markTest(tx, ctx, type, id, reason) {
  if (!Object.hasOwn(TESTABLE, type)) throw notFound();
  const [table, entity, entries] = TESTABLE[type];
  const row = await tx[table].findUnique({ where: { id } });
  if (!row) throw notFound();
  if (row.isTest) throw conflict('This is already marked as test.');
  await tx[table].update({ where: { id }, data: { isTest: true } });
  await audit(tx, ctx, 'Marked as test', entity, id, `${row.code}: ${reason}`);
  await pullFromRuns(tx, ctx, entries(id), `${row.code} is marked as test`);
}

// ---- the file the bank got -------------------------------------------------------------
// Returns false when the file is not the approved one. The attempt is saved before it is refused.
export async function confirmSent(tx, ctx, id, buffer) {
  const { run } = await approvedFile(tx, id);
  if (run.approvedById === ctx.user.id) throw conflict('You approved this run, so another person must send it.');
  if (run.sentHash) throw conflict('The bank file for this run is already confirmed.');
  const sentHash = sha256(buffer);
  if (sentHash !== run.fileHash) {
    await audit(tx, ctx, 'Wrong bank file', 'PayoutRun', id, `${run.number}: the file has ${sentHash}, the approved one ${run.fileHash}`);
    return false;
  }
  await tx.payoutRun.update({ where: { id }, data: { sentHash, sentAt: new Date(), sentById: ctx.user.id } });
  await audit(tx, ctx, 'Bank file sent', 'PayoutRun', id, `${run.number}: ${sentHash}`);
  return true;
}
