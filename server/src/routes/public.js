// Pages that work without a login: the candidate's consent link and a CR's referral link.
import { Router } from 'express';
import { policy } from '../config.js';
import { change, db } from '../db.js';
import { AppError, notFound } from '../lib/errors.js';
import { discardFile, RESUME, storeFile, upload } from '../lib/files.js';
import { email, id, optText, parse, phone, text, yes, z } from '../lib/validate.js';
import { limit } from '../middleware/limits.js';
import { answerConsent, findConsent, submitCandidate } from '../services/referrals.js';

export const publicRouter = Router();

publicRouter.get('/consent/:token', limit('consent', 60, 15), async (req, res) => {
  const c = await findConsent(db, req.params.token);
  res.json({
    status: c.status, name: c.candidate.name, job: c.application.requirement.title, location: c.application.requirement.location,
    referredBy: c.application.partner.name, noticeVersion: c.noticeVersion,
  });
});

publicRouter.post('/consent/:token', limit('consent-answer', 20, 15), async (req, res) => {
  const { agree } = parse(z.object({ agree: z.boolean() }), req.body);
  const status = await change((tx) => answerConsent(tx, { actorName: 'Candidate', ip: req.ip }, req.params.token, agree));
  res.json({ status });
});

const referrer = async (code) => {
  const p = await db.partner.findUnique({ where: { referralCode: String(code).toUpperCase() } });
  if (!p || p.role !== 'CR' || p.status !== 'ACTIVE') throw notFound('This referral link is not active.');
  return p;
};
const jobView = (j) => ({ id: j.id, title: j.title, department: j.department, location: j.location, experience: j.experience, salary: j.salaryText, description: j.description });

publicRouter.get('/refer/:code', limit('refer', 120, 15), async (req, res) => {
  const p = await referrer(req.params.code);
  const jobs = await db.requirement.findMany({ where: { status: 'OPEN', openToAll: true }, orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ referredBy: p.name, jobs: jobs.map(jobView) });
});

const application = z.object({
  jobId: id, name: text('your full name'), phone, email, city: optText(80), experience: optText(60),
  consent: yes('Please tick the box to share your details with TeamLink.'),
});
publicRouter.post('/refer/:code', limit('refer-apply', 10, 60), upload.single('file'), async (req, res) => {
  const p = await referrer(req.params.code);
  const d = parse(application, req.body);
  const file = req.file ? await storeFile(req.file, RESUME) : null;
  await intake({ actorName: `${d.name} (referral page)`, ip: req.ip }, p, d.jobId, { ...d, note: 'Sent through the referral page' }, file);
  res.status(201).json({ message: 'Thank you. TeamLink will contact you.' });
});

export async function intake(ctx, partner, jobId, data, file) {
  let result;
  try {
    result = await change((tx) => submitCandidate(tx, ctx, partner, jobId, data, file));
  } finally {
    if (file && !result?.kept) await discardFile(file);
  }
  if (result.limited) throw new AppError(429, `You can send ${policy.maxSubmissionsPerDay} referrals a day. Please continue tomorrow.`);
  return result;
}
