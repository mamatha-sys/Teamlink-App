// Pages that work without a login.
import { Router } from 'express';
import { config } from '../config.js';
import { change, db } from '../db.js';
import { notFound } from '../lib/errors.js';
import { discardFile, RESUME, storeFile, upload } from '../lib/files.js';
import { smsOn } from '../lib/sms.js';
import { day, email, id, optText, parse, phone, text, yes, z } from '../lib/validate.js';
import { limit } from '../middleware/limits.js';
import { consentTexts, pages } from '../legal.js';
import { declarationDue } from '../services/conduct.js';
import { autoConsentLink, sendConsentCode, wrongConsentCode } from '../services/sms.js';
import { answerConsent, findConsent, submitCandidate } from '../services/referrals.js';
import { readResume, submissionSignals } from '../services/signals-submission.js';

export const publicRouter = Router();

publicRouter.get('/company', (req, res) => res.json(config.company));

publicRouter.get('/pages/:slug', (req, res) => {
  if (!Object.hasOwn(pages, req.params.slug)) throw notFound('This page does not exist.');
  res.json({ texts: pages[req.params.slug] });
});

// Lets a candidate or client check that someone really is a TeamLink partner.
publicRouter.get('/verify/:code', limit('verify', 30, 15), async (req, res) => {
  const p = await db.partner.findUnique({ where: { code: String(req.params.code).trim().toUpperCase() } });
  if (!p || !['ACTIVE', 'SUSPENDED'].includes(p.status)) throw notFound('No TeamLink partner has this ID.');
  res.json({ code: p.code, name: p.name, role: p.role, active: p.status === 'ACTIVE' });
});

publicRouter.get('/consent/:token', limit('consent', 60, 15), async (req, res) => {
  const c = await findConsent(db, req.params.token);
  const s = c.submission;
  res.json({ texts: consentTexts, status: c.status, name: s.name, job: s.requirement.title, location: s.requirement.location, referredBy: s.partner.name, partnerCode: s.partner.code, forwardTo: s.forwarded ? s.requirement.client.name : null, needsCode: smsOn() });
});
publicRouter.post('/consent/:token/code', limit('consent-code', 10, 15), async (req, res) => {
  res.json(await sendConsentCode({ actorName: 'Candidate', ip: req.ip, deviceId: req.deviceId }, req.params.token));
});
publicRouter.post('/consent/:token', limit('consent-answer', 20, 15), async (req, res) => {
  const { agree, code, ...shown } = parse(z.object({ agree: z.boolean(), code: optText(10), lang: z.string().max(5).optional(), textHash: z.string().max(64).optional() }), req.body);
  const ctx = { actorName: 'Candidate', ip: req.ip, deviceId: req.deviceId, userAgent: String(req.get('user-agent') || '').slice(0, 200), shown };
  const { wrong, status } = await change(async (tx) => {
    const problem = await wrongConsentCode(tx, req.params.token, agree, code);
    return problem ? { wrong: problem } : { status: await answerConsent(tx, ctx, req.params.token, agree) };
  });
  if (wrong) throw wrong;
  res.json({ status });
});

const referrer = async (code) => {
  const p = await db.partner.findUnique({ where: { referralCode: String(code).toUpperCase() } });
  if (!p || p.role !== 'CR' || p.status !== 'ACTIVE' || declarationDue(p)) throw notFound('This referral link is not active.');
  return p;
};
publicRouter.get('/refer/:code', limit('refer', 120, 15), async (req, res) => {
  const p = await referrer(req.params.code);
  const jobs = await db.requirement.findMany({ where: { status: 'OPEN', openToAll: true, client: { agreements: { some: { status: 'APPROVED' } } } }, orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ referredBy: p.name, jobs: jobs.map((j) => ({ id: j.id, title: j.title, location: j.location, experience: j.experience, ctcFrom: j.ctcFrom, ctcTo: j.ctcTo })) });
});

export const personBody = { jobId: id, name: text('the full name'), dob: day('the date of birth'), phone, email, city: optText(80), experience: optText(60), councilNo: optText(40) };
publicRouter.post('/refer/:code', limit('refer-apply', 10, 60), upload.single('file'), async (req, res) => {
  const p = await referrer(req.params.code);
  const d = parse(z.object({ ...personBody, consent: yes('Please tick the box to share your details with TeamLink.') }), req.body);
  const file = req.file ? await storeFile(req.file, RESUME, null, { actorName: 'Referral page', ip: req.ip }) : null;
  // The referrer accepted these terms when they took their link; the amount is fixed now.
  // Staff see why someone was refused. The page does not say, or anyone could look up whom TeamLink knows.
  await intake({ actorName: 'Referral page', ip: req.ip, deviceId: req.deviceId }, p, d.jobId, { ...d, accept: true, note: 'Sent through the referral page' }, file, true);
  res.status(201).json({ ok: true });
});

export async function intake(ctx, partner, jobId, data, file, quiet = false) {
  let result;
  try {
    const resume = file && await readResume(file);
    result = await change(async (tx) => {
      const r = await submitCandidate(tx, ctx, partner, jobId, data, file);
      if (r.submission) await submissionSignals(tx, ctx, partner, r.submission, resume);
      return r;
    });
  } finally {
    if (file && !result?.kept) await discardFile(file);
  }
  if (result.refused && !quiet) throw result.refused;
  if (result.submission?.outcome === 'WAITING') await autoConsentLink(ctx, result.submission.id);
  return result;
}
