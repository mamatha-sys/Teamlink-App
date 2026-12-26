// Risk signals from what partners send and which accounts belong together (V2 section 10.2).
// They only add points. A person decides every case.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, policy } from '../config.js';
import { addDays, today, ymd } from '../lib/dates.js';
import { likeness, resumeSketch } from '../lib/resume-text.js';
import { checkDevice, counted, signal } from './fraud.js';

// ---- a new referral -------------------------------------------------------------
// Slow work, so call it before change().
export async function readResume(file) {
  return { sha256: file.sha256, sketch: await resumeSketch(await fs.readFile(path.join(config.storageDir, file.storedName)), file.mime) };
}

export async function submissionSignals(tx, ctx, partner, s, resume) {
  const raise = (code, key, evidence) => signal(tx, ctx, { code, partnerId: partner.id, submissionId: s.id, key, evidence: `${s.code}: ${evidence}` });
  await checkSpeed(tx, ctx, partner, raise);
  await checkNumbers(tx, partner, s, raise);
  if (resume) await checkResume(tx, s, resume, raise);
}

// Only what the partner sent. Many people may answer a referral link in the same minutes.
async function checkSpeed(tx, ctx, partner, raise) {
  if (!ctx.user) return;
  const recent = await tx.submission.findMany({ where: { partnerId: partner.id, createdAt: { gt: new Date(Date.now() - policy.burst.minutes * 60_000) } }, select: { id: true } });
  if (recent.length < policy.burst.referrals) return;
  const own = await tx.auditLog.count({ where: { entity: 'Submission', entityId: { in: recent.map((r) => r.id) }, actorId: ctx.user.id, action: { startsWith: 'Referral ' } } });
  if (own >= policy.burst.referrals) await raise('BURST', ymd(today()), `${own} referrals within ${policy.burst.minutes} minutes`);
}

// Two numbers in a row are normal in a family, so it takes three people.
async function checkNumbers(tx, partner, s, raise) {
  if (config.voipPrefixes.some((p) => s.phoneKey.startsWith(p))) await raise('ODD_NUMBERS', `internet:${s.phoneKey}`, 'the phone is an internet (VoIP) number');
  const n = Number(s.phoneKey);
  const near = await tx.submission.findMany({
    where: { partnerId: partner.id, phoneKey: { gte: String(n - policy.numberRun.within), lte: String(n + policy.numberRun.within) }, createdAt: { gt: addDays(new Date(), -policy.scoreDays) } },
    distinct: ['phoneKey'], orderBy: { phoneKey: 'asc' },
  });
  if (near.length >= policy.numberRun.people) await raise('ODD_NUMBERS', `run:${near[0].phoneKey.slice(0, 8)}`, `phone numbers almost in a row: ${near.map((x) => x.code).join(', ')}`);
}

// The same person sent again, for another job or by another partner, is not a reused resume.
async function checkResume(tx, s, { sha256, sketch }, raise) {
  const others = { submission: { NOT: { OR: [{ phoneKey: s.phoneKey }, { emailKey: s.emailKey }, { nameKey: s.nameKey, dob: s.dob }] } } };
  const include = { submission: { select: { code: true } } };
  const same = await tx.resumePrint.findFirst({ where: { sha256, ...others }, include });
  // Texts that are mostly the same share some of their first few numbers.
  const near = same || !sketch.length ? [] : await tx.resumePrint.findMany({ where: { sketch: { hasSome: sketch.slice(0, 20) }, ...others }, include, orderBy: { createdAt: 'desc' }, take: 200 });
  await tx.resumePrint.create({ data: { submissionId: s.id, sha256, sketch } });
  if (same) return raise('RESUME_REUSED', s.id, `the same resume file as ${same.submission.code}, which is another person`);
  const [best] = near.map((r) => ({ code: r.submission.code, score: likeness(r.sketch, sketch) })).sort((a, b) => b.score - a.score);
  if (best?.score >= policy.resumeLikeness) await raise('RESUME_REUSED', s.id, `the resume text is about ${Math.round(best.score * 100)}% the same as ${best.code}, which is another person`);
}

// ---- consent ---------------------------------------------------------------------
// A shared network can be one home, office or mobile company, so it is recorded once
// and riskOf() ignores it until there is something else.
export async function consentSignal(tx, ctx, s) {
  const seen = (where) => tx.session.findFirst({ where: { user: { partnerId: s.partnerId }, ...where } });
  const add = (code, what) => signal(tx, ctx, { code, partnerId: s.partnerId, submissionId: s.id, key: s.id, evidence: `${s.code}: answered from ${what} the partner signs in from` });
  if (ctx.deviceId && await seen({ deviceId: ctx.deviceId })) return add('SAME_DEVICE_CONSENT', 'a device');
  if (!ctx.ip || !await seen({ ip: ctx.ip })) return;
  if (await tx.fraudSignal.findFirst({ where: { code: 'SAME_NETWORK_CONSENT', ...counted(s.partnerId) } })) return;
  await add('SAME_NETWORK_CONSENT', 'a network');
}

// ---- links to a flagged or banned partner ------------------------------------------
const FLAGGED = { OR: [{ status: 'SUSPENDED' }, { cases: { some: { status: 'CONFIRMED' } } }] };
const isFlagged = (tx, id) => tx.partner.findFirst({ where: { id, ...FLAGGED } });

// One shared device or account is one fact: it is not counted again if the two partners already have points for it.
async function link(tx, ctx, partner, flagged, how, sharedCode, evidence) {
  const pair = [partner.id, flagged.id].sort().join(':');
  if (sharedCode && await tx.fraudSignal.findFirst({ where: { dedupeKey: `${sharedCode}:${partner.id}:${pair}`, ...counted(partner.id) } })) return;
  await signal(tx, ctx, { code: 'FLAGGED_LINK', partnerId: partner.id, key: `${how}:${flagged.id}`, evidence: `${evidence} ${flagged.code}, a suspended or flagged partner` });
}

export async function checkSignIn(tx, ctx, partner, deviceId) {
  if (!deviceId) return;
  const onDevice = { NOT: { id: partner.id }, user: { sessions: { some: { deviceId } } } };
  const says = (p) => `${p.code} signed in on a device used by`;
  if (await isFlagged(tx, partner.id)) {
    for (const p of await tx.partner.findMany({ where: { AND: [onDevice, { NOT: FLAGGED }] } })) await link(tx, ctx, p, partner, 'device', 'SHARED_DEVICE', says(p));
    return;
  }
  const flagged = await tx.partner.findFirst({ where: { AND: [onDevice, FLAGGED] } });
  if (flagged) await link(tx, ctx, partner, flagged, 'device', 'SHARED_DEVICE', says(partner));
  else await checkDevice(tx, ctx, partner, deviceId);
}

// These answer true after saving the alert; the caller then refuses.
export async function flaggedBank(tx, ctx, partner, { accountHash, last4 }) {
  const flagged = await tx.partner.findFirst({ where: { NOT: { id: partner.id }, bankAccounts: { some: { accountHash } }, ...FLAGGED } });
  if (flagged) await link(tx, ctx, partner, flagged, 'bank', 'SHARED_BANK', `${partner.code} tried to use the bank account ending ${last4} of`);
  return !!flagged;
}

export async function flaggedPan(tx, ctx, partner, panHash) {
  const flagged = await tx.partner.findFirst({ where: { NOT: { id: partner.id }, panHash, ...FLAGGED } });
  if (flagged) await link(tx, ctx, partner, flagged, 'pan', null, `${partner.code} tried to use the PAN of`);
  return !!flagged;
}

// Nobody is registered yet, so the alert has no partner.
export async function flaggedContact(tx, ctx, { name, phoneKey, emailKey }) {
  const flagged = await tx.partner.findFirst({ where: { AND: [{ OR: [{ phoneKey }, { emailKey }] }, FLAGGED] } });
  if (flagged) await signal(tx, ctx, { code: 'FLAGGED_LINK', key: `contact:${flagged.id}:${ymd(today())}`, evidence: `${name} tried to register with the phone or email of ${flagged.code}, a suspended or flagged partner` });
  return !!flagged;
}
