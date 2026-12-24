// Pages that work without a login.
import { Router } from 'express';
import { config } from '../config.js';
import { change, db } from '../db.js';
import { notFound } from '../lib/errors.js';
import { discardFile, RESUME, storeFile, upload } from '../lib/files.js';
import { day, email, id, optText, parse, phone, text, yes, z } from '../lib/validate.js';
import { limit } from '../middleware/limits.js';
import { answerConsent, findConsent, submitCandidate } from '../services/referrals.js';

export const publicRouter = Router();

publicRouter.get('/company', (req, res) => res.json(config.company));

// Lets a candidate or client check that someone really is a TeamLink partner.
publicRouter.get('/verify/:code', limit('verify', 30, 15), async (req, res) => {
  const p = await db.partner.findUnique({ where: { code: String(req.params.code).trim().toUpperCase() } });
  if (!p || !['ACTIVE', 'SUSPENDED'].includes(p.status)) throw notFound('No TeamLink partner has this ID.');
  res.json({ code: p.code, name: p.name, role: p.role, active: p.status === 'ACTIVE' });
});

publicRouter.get('/consent/:token', limit('consent', 60, 15), async (req, res) => {
  const c = await findConsent(db, req.params.token);
  const s = c.submission;
  res.json({ status: c.status, name: s.name, job: s.requirement.title, location: s.requirement.location, referredBy: s.partner.name, partnerCode: s.partner.code });
});
publicRouter.post('/consent/:token', limit('consent-answer', 20, 15), async (req, res) => {
  const { agree } = parse(z.object({ agree: z.boolean() }), req.body);
  const ctx = { actorName: 'Candidate', ip: req.ip, deviceId: req.deviceId };
  res.json({ status: await change((tx) => answerConsent(tx, ctx, req.params.token, agree)) });
});

const referrer = async (code) => {
  const p = await db.partner.findUnique({ where: { referralCode: String(code).toUpperCase() } });
  if (!p || p.role !== 'CR' || p.status !== 'ACTIVE') throw notFound('This referral link is not active.');
  return p;
};
publicRouter.get('/refer/:code', limit('refer', 120, 15), async (req, res) => {
  const p = await referrer(req.params.code);
  const jobs = await db.requirement.findMany({ where: { status: 'OPEN', openToAll: true, client: { agreements: { some: { status: 'APPROVED' } } } }, orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ referredBy: p.name, jobs: jobs.map((j) => ({ id: j.id, title: j.title, location: j.location, experience: j.experience, ctcFrom: j.ctcFrom, ctcTo: j.ctcTo, description: j.description })) });
});

export const personBody = { jobId: id, name: text('the full name'), dob: day('the date of birth'), phone, email, city: optText(80), experience: optText(60), councilNo: optText(40) };
publicRouter.post('/refer/:code', limit('refer-apply', 10, 60), upload.single('file'), async (req, res) => {
  const p = await referrer(req.params.code);
  const d = parse(z.object({ ...personBody, consent: yes('Please tick the box to share your details with TeamLink.') }), req.body);
  const file = req.file ? await storeFile(req.file, RESUME) : null;
  // The referrer accepted these terms when they took their link; the amount is fixed now.
  await intake({ actorName: `${d.name} (referral page)`, ip: req.ip, deviceId: req.deviceId }, p, d.jobId, { ...d, accept: true, note: 'Sent through the referral page' }, file);
  res.status(201).json({ ok: true });
});

export async function intake(ctx, partner, jobId, data, file) {
  let result;
  try {
    result = await change((tx) => submitCandidate(tx, ctx, partner, jobId, data, file));
  } finally {
    if (file && !result?.kept) await discardFile(file);
  }
  if (result.refused) throw result.refused;
  return result;
}
