// Looking up the name on a PAN or bank account, and what every check found.
import { Router } from 'express';
import { config } from '../config.js';
import { change, db } from '../db.js';
import { decrypt } from '../lib/crypto.js';
import { conflict, notFound } from '../lib/errors.js';
import { allow, signedIn } from '../middleware/auth.js';
import { limit } from '../middleware/limits.js';
import { accountToCheck, panToCheck, saveAccountCheck, savePanCheck } from '../services/nameChecks.js';
import { lookupAccount, lookupPan } from '../services/nameLookup.js';

export const nameChecksRouter = Router();
nameChecksRouter.use(signedIn('staff'));
const LOOKUP = [allow('SUPER_ADMIN', 'FINANCE'), limit('name-lookup', 60, 60), (req, res, next) => {
  if (!config.nameLookup) throw conflict('No lookup service is set up. Type the name instead.');
  next();
}];

nameChecksRouter.get('/:partnerId', async (req, res) => {
  const p = await db.partner.findUnique({ where: { id: req.params.partnerId }, include: { bankAccounts: true } });
  if (!p) throw notFound();
  const rows = await db.nameCheck.findMany({ where: { partnerId: p.id }, orderBy: { createdAt: 'desc' }, take: 20 });
  const users = await db.user.findMany({ where: { id: { in: rows.map((r) => r.createdById) } }, select: { id: true, name: true } });
  const label = (r) => {
    if (r.kind === 'PAN') return r.subjectId === p.panHash ? 'PAN' : 'Earlier PAN';
    return `Bank account ending ${p.bankAccounts.find((b) => b.id === r.subjectId)?.last4}`;
  };
  res.json({
    lookup: !!config.nameLookup,
    checks: rows.map((r) => ({ id: r.id, of: label(r), result: r.result, name: r.name, typed: r.typed, reference: r.reference, by: users.find((u) => u.id === r.createdById)?.name, at: r.createdAt })),
  });
});

// The service is asked outside change(), because it can take many seconds.
nameChecksRouter.post('/pan/:partnerId', LOOKUP, async (req, res) => {
  const p = await panToCheck(db, req.params.partnerId);
  const answer = await lookupPan(decrypt(p.panEnc), p.name);
  const result = await change((tx) => savePanCheck(tx, req.ctx, p.id, answer, p.panHash));
  res.json({ result, name: answer.name ?? null });
});
nameChecksRouter.post('/bank/:accountId', LOOKUP, async (req, res) => {
  const b = await accountToCheck(db, req.params.accountId);
  const answer = await lookupAccount(decrypt(b.accountEnc), b.ifsc);
  const result = await change((tx) => saveAccountCheck(tx, req.ctx, b.id, answer));
  res.json({ result, name: answer.name ?? null });
});
