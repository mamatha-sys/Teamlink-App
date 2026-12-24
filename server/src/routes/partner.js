// Everything a partner can do. The partner always comes from the session, never
// from the request, and "not yours" answers exactly like "does not exist".
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { config, policy } from '../config.js';
import { change, db, nextCode } from '../db.js';
import { audit } from '../lib/audit.js';
import { encrypt, lookupHash } from '../lib/crypto.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { RESUME, storeFile, upload } from '../lib/files.js';
import { companyKey, domainKey, phoneKey } from '../lib/normalize.js';
import { account, email, id, ifsc, optEmail, optGstin, optText, pan, parse, phone, text, yes, z } from '../lib/validate.js';
import { limit } from '../middleware/limits.js';
import { activePartner, signedIn } from '../middleware/auth.js';
import { checkBankAccount } from '../services/fraud.js';
import { currentRule, describeEntries, partnerBlocks } from '../services/money.js';
import { visibleJobs } from '../services/referrals.js';
import { today } from '../lib/dates.js';
import { intake } from './public.js';

export const partnerRouter = Router();
partnerRouter.use(signedIn('partner'));

// ---- profile ---------------------------------------------------------------------
const bankView = (b) => b && { holder: b.holder, last4: b.last4, ifsc: b.ifsc, status: b.status, usableFrom: b.usableFrom };

partnerRouter.get('/profile', async (req, res) => {
  const p = req.partner;
  const accounts = await db.partnerBankAccount.findMany({ where: { partnerId: p.id, status: { in: ['PENDING', 'VERIFIED'] } }, orderBy: { createdAt: 'desc' } });
  const rule = await currentRule(db, p.role, today());
  res.json({
    code: p.code, role: p.role, name: p.name, phone: p.phone, email: p.email, city: p.city, status: p.status, statusNote: p.status === 'REJECTED' ? p.statusNote : null,
    panLast4: p.panLast4, gstin: p.gstin, referralLink: p.role === 'CR' && p.status === 'ACTIVE' ? `${config.appUrl}/r/${p.referralCode}` : null,
    bank: { current: bankView(accounts.find((a) => a.status === 'VERIFIED')), waiting: bankView(accounts.find((a) => a.status === 'PENDING')), waitHours: policy.bankWaitHours },
    terms: rule && { basis: rule.basis, percentBp: rule.percentBp, fixedAmount: rule.fixedAmount, guaranteeDays: rule.guaranteeDays },
    twoStep: !!req.user.mfaEnabledAt,
  });
});

partnerRouter.put('/profile/tax', async (req, res) => {
  const p = req.partner;
  if (p.panHash && p.status !== 'PENDING') throw conflict('Your tax details are verified. Contact TeamLink to change them.');
  const d = parse(z.object({ pan, gstin: optGstin }), req.body);
  if (d.gstin && d.gstin.slice(2, 12) !== d.pan) throw bad('This GSTIN does not belong to this PAN.', 'gstin');
  const panHash = lookupHash('pan', d.pan);
  await change(async (tx) => {
    if (await tx.partner.findFirst({ where: { panHash, NOT: { id: p.id } } })) throw conflict('This PAN is already registered. Contact TeamLink.', { field: 'pan' });
    await tx.partner.update({ where: { id: p.id }, data: { panEnc: encrypt(d.pan), panHash, panLast4: d.pan.slice(-4), gstin: d.gstin ?? null, gstRegistered: !!d.gstin } });
    await audit(tx, req.ctx, 'Tax details saved', 'Partner', p.id, `PAN ending ${d.pan.slice(-4)}${d.gstin ? `, GSTIN ${d.gstin}` : ''}`);
  });
  res.json({ ok: true });
});

partnerRouter.post('/profile/bank', limit('bank', 10, 60), async (req, res) => {
  const p = req.partner;
  const d = parse(z.object({ holder: text('the account holder name'), account, accountAgain: account, ifsc, password: z.string({ error: 'Enter your password.' }).max(200) }), req.body);
  if (d.account !== d.accountAgain) throw bad('The two account numbers are different.', 'accountAgain');
  if (!await bcrypt.compare(d.password, req.user.passwordHash)) throw bad('That password is not right.', 'password');
  await change(async (tx) => {
    await tx.partnerBankAccount.updateMany({ where: { partnerId: p.id, status: 'PENDING' }, data: { status: 'REPLACED' } });
    const row = await tx.partnerBankAccount.create({
      data: { partnerId: p.id, holder: d.holder, accountEnc: encrypt(d.account), accountHash: lookupHash('bank', d.account), last4: d.account.slice(-4), ifsc: d.ifsc },
    });
    await audit(tx, req.ctx, 'Bank account submitted', 'Partner', p.id, `Ending ${row.last4}, ${d.ifsc}`);
    await checkBankAccount(tx, req.ctx, p, row);
  });
  res.status(201).json({ ok: true });
});

// ---- home ----------------------------------------------------------------------------
partnerRouter.get('/home', async (req, res) => {
  const partnerId = req.partner.id;
  const [stages, leads, entries, block] = await Promise.all([
    db.application.groupBy({ by: ['stage'], where: { partnerId }, _count: true }),
    db.clientLead.groupBy({ by: ['status'], where: { partnerId }, _count: true }),
    describeEntries(db, { partnerId }),
    partnerBlocks(db, req.partner),
  ]);
  const sum = (...states) => entries.filter((e) => states.includes(e.state)).reduce((n, e) => n + e.amount, 0);
  res.json({
    status: req.partner.status,
    needs: { tax: !req.partner.panHash, bank: !block.bank && !await db.partnerBankAccount.count({ where: { partnerId, status: 'PENDING' } }) },
    stages: Object.fromEntries(stages.map((s) => [s.stage, s._count])),
    leads: Object.fromEntries(leads.map((l) => [l.status, l._count])),
    money: { waiting: sum('WAITING'), ready: sum('READY', 'IN_PAYOUT', 'DEDUCT'), paid: sum('PAID', 'RECOVERED') },
  });
});

// ---- jobs and candidates ------------------------------------------------------------------
const jobView = (j) => ({
  id: j.id, code: j.code, title: j.title, department: j.department, location: j.location, experience: j.experience, salary: j.salaryText,
  description: j.description, openings: j.openings, client: j.showClientName ? j.client.name : null, createdAt: j.createdAt,
});

partnerRouter.get('/jobs', activePartner('FR', 'CR'), async (req, res) => {
  const jobs = await db.requirement.findMany({ where: visibleJobs(req.partner), include: { client: true }, orderBy: { createdAt: 'desc' }, take: 200 });
  res.json(jobs.map(jobView));
});

const referral = z.object({
  jobId: id, name: text("the candidate's full name"), phone, email, city: optText(80), experience: optText(60), note: optText(500),
  consent: yes('Confirm that the person knows you are sharing their details.'),
});
partnerRouter.post('/referrals', activePartner('FR', 'CR'), limit('referral', 60, 60), upload.single('file'), async (req, res) => {
  const d = parse(referral, req.body);
  if (!req.file && req.partner.role === 'FR') throw bad(RESUME.message, 'file');
  const file = req.file ? await storeFile(req.file, RESUME, req.user.id) : null;
  const { submission } = await intake(req.ctx, req.partner, d.jobId, d, file);
  res.status(201).json({ code: submission.code, message: 'Received. TeamLink will check it, and you can follow the status here.' });
});

const STATUS = { NEW: 'Received', SCREENING: 'Screening', INTERVIEW: 'Interview', SELECTED: 'Selected', JOINED: 'Joined', LEFT: 'Left', REJECTED: 'Not selected' };
partnerRouter.get('/referrals', activePartner('FR', 'CR'), async (req, res) => {
  const partnerId = req.partner.id;
  // An application moved to this partner by a dispute has someone else's submission, so both lists are read.
  const [subs, moved] = await Promise.all([
    db.submission.findMany({ where: { partnerId }, include: { requirement: true, application: true, candidate: true }, orderBy: { createdAt: 'desc' }, take: 500 }),
    db.application.findMany({ where: { partnerId, NOT: { submission: { partnerId } } }, include: { requirement: true, candidate: true }, orderBy: { createdAt: 'desc' }, take: 500 }),
  ]);
  const disputes = new Set((await db.dispute.findMany({ where: { partnerId, status: 'OPEN' } })).map((d) => d.submissionId));
  res.json([
    ...moved.map((a) => ({ id: a.id, code: a.code, name: a.candidate.name, job: a.requirement.title, createdAt: a.createdAt, status: STATUS[a.stage], stage: a.stage })),
    ...subs.map((s) => {
      const mine = s.application?.partnerId === partnerId;
      return {
        id: s.id, code: s.code, name: s.name, job: s.requirement.title, createdAt: s.createdAt, stage: mine ? s.application.stage : null,
        status: mine ? STATUS[s.application.stage] : disputes.has(s.id) ? 'Dispute open' : 'Not credited', canDispute: !mine && s.outcome !== 'BLOCKED' && !disputes.has(s.id),
      };
    }),
  ]);
});

// ---- client leads ----------------------------------------------------------------------------
const lead = z.object({
  companyName: text('the company name', 160), gstin: optGstin, domain: optText(120), contactName: text('the contact person'), phone, email: optEmail, city: optText(80), note: optText(500),
});
partnerRouter.post('/leads', activePartner('CAP'), limit('lead', 30, 60), async (req, res) => {
  const d = parse(lead, req.body);
  if (d.domain && !domainKey(d.domain)) throw bad('Enter the company website, like example.com.', 'domain');
  const row = await change(async (tx) => {
    const again = await tx.clientLead.findFirst({ where: { partnerId: req.partner.id, status: 'SUBMITTED', nameKey: companyKey(d.companyName) } });
    if (again) throw conflict(`You already sent this company (${again.code}).`);
    const created = await tx.clientLead.create({
      data: { ...d, code: await nextCode(tx, 'lead', 'LEAD', 4), partnerId: req.partner.id, nameKey: companyKey(d.companyName), domain: domainKey(d.domain), phoneKey: phoneKey(d.phone) },
    });
    await audit(tx, req.ctx, 'Client lead received', 'ClientLead', created.id, `${created.code}: ${d.companyName}`);
    return created;
  });
  res.status(201).json({ code: row.code, message: 'Received. TeamLink will review this company and update the status here.' });
});

partnerRouter.get('/leads', activePartner('CAP'), async (req, res) => {
  const rows = await db.clientLead.findMany({ where: { partnerId: req.partner.id }, orderBy: { createdAt: 'desc' }, take: 500 });
  const clientIds = rows.map((r) => r.clientId).filter(Boolean);
  const [claims, joined, disputes] = await Promise.all([
    db.ownershipClaim.findMany({ where: { partnerId: req.partner.id, subjectType: 'CLIENT', status: 'ACTIVE', subjectId: { in: clientIds } } }),
    db.application.findMany({ where: { stage: { in: ['JOINED', 'LEFT'] }, requirement: { clientId: { in: clientIds } } }, select: { requirement: { select: { clientId: true } } } }),
    db.dispute.findMany({ where: { partnerId: req.partner.id, status: 'OPEN' } }),
  ]);
  const until = new Map(claims.map((c) => [c.subjectId, c.endsAt]));
  const words = { SUBMITTED: 'Under review', ACCEPTED: 'Accepted', REJECTED: 'Not credited' };
  res.json(rows.map((r) => ({
    id: r.id, code: r.code, companyName: r.companyName, contactName: r.contactName, createdAt: r.createdAt, status: words[r.status], protectedUntil: until.get(r.clientId) ?? null,
    joinings: joined.filter((j) => j.requirement.clientId === r.clientId).length, canDispute: r.status === 'REJECTED' && !disputes.some((d) => d.leadId === r.id),
  })));
});

// ---- disputes ------------------------------------------------------------------------------------
partnerRouter.post('/disputes', activePartner(), limit('dispute', 10, 60), async (req, res) => {
  const d = parse(z.object({ submissionId: id.optional(), leadId: id.optional(), reason: text('why you should be credited', 1000, 10) }), req.body);
  const partnerId = req.partner.id;
  await change(async (tx) => {
    let subject;
    if (d.submissionId) {
      const s = await tx.submission.findFirst({ where: { id: d.submissionId, partnerId, outcome: { in: ['DUPLICATE', 'ACCEPTED'] } }, include: { application: true } });
      if (!s || s.application?.partnerId === partnerId) throw notFound();
      subject = { subjectType: 'CANDIDATE', subjectId: s.candidateId };
    } else {
      const l = d.leadId && await tx.clientLead.findFirst({ where: { id: d.leadId, partnerId, status: 'REJECTED' } });
      if (!l) throw notFound();
      subject = l.clientId && { subjectType: 'CLIENT', subjectId: l.clientId };
    }
    if (await tx.dispute.findFirst({ where: { partnerId, status: 'OPEN', submissionId: d.submissionId ?? null, leadId: d.leadId ?? null } })) throw conflict('You already have an open dispute for this.');
    const claim = subject && await tx.ownershipClaim.findFirst({ where: { ...subject, status: { in: ['PENDING', 'ACTIVE'] }, NOT: { partnerId } } });
    const row = await tx.dispute.create({ data: { code: await nextCode(tx, 'dispute', 'DSP', 4), partnerId, claimId: claim?.id, submissionId: d.submissionId, leadId: d.submissionId ? null : d.leadId, reason: d.reason } });
    await audit(tx, req.ctx, 'Dispute raised', 'Dispute', row.id, row.code);
  });
  res.status(201).json({ message: 'Your dispute was sent. TeamLink will review it.' });
});

// ---- earnings ----------------------------------------------------------------------------------------
partnerRouter.get('/earnings', activePartner(), async (req, res) => {
  const partnerId = req.partner.id;
  const isCap = req.partner.role === 'CAP';
  const [entries, payouts] = await Promise.all([
    describeEntries(db, { partnerId }),
    db.payout.findMany({ where: { partnerId, NOT: { status: 'CANCELLED' } }, include: { bankAccount: true }, orderBy: { createdAt: 'desc' } }),
  ]);
  res.json({
    entries: entries.map((e) => ({
      id: e.id, type: e.type, amount: e.amount, state: e.state, holdUntil: e.holdUntil, createdAt: e.createdAt,
      reasons: e.reasons.filter((r) => ['CLIENT_NOT_PAID', 'GUARANTEE'].includes(r)).concat(e.reasons.some((r) => ['FROZEN', 'DISPUTE'].includes(r)) ? ['REVIEW'] : []),
      // A client partner learns that a joining happened, not who joined.
      label: isCap ? `${e.application.requirement.client.name}: ${e.application.requirement.title}` : `${e.application.candidate.name}: ${e.application.requirement.title}`,
    })),
    payouts: payouts.map((p) => ({ id: p.id, number: p.number, gross: p.gross, gst: p.gst, tds: p.tds, net: p.net, status: p.status, paidOn: p.paidOn, reference: p.reference, account: p.bankAccount.last4, createdAt: p.createdAt })),
  });
});
