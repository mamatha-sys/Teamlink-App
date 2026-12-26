// Everything a partner can do. The partner always comes from the session, never
// from the request, and "not yours" answers exactly like "does not exist".
import { Router } from 'express';
import { config, policy } from '../config.js';
import { change, db, nextCode } from '../db.js';
import { audit, textMark } from '../lib/audit.js';
import { encrypt, lookupHash } from '../lib/crypto.js';
import { addDays, addWorkingDays, dayOf, today } from '../lib/dates.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { discardFile, PHOTO, RESUME, storeFile, upload } from '../lib/files.js';
import { smsOn } from '../lib/sms.js';
import { domainKey } from '../lib/normalize.js';
import { account, id, ifsc, optEmail, optGstin, optPan, optText, pan, parse, phone, text, yes, z } from '../lib/validate.js';
import { limit } from '../middleware/limits.js';
import { activePartner, everActive, signedIn } from '../middleware/auth.js';
import { chasedBy, decideBy, headId, headOf, inGroup } from '../services/client-groups.js';
import { createLead, expireLeads, recordFollowUp } from '../services/clients.js';
import { bankProblem, signal, staffMatch } from '../services/fraud.js';
import { mailBankRequested } from '../services/mail.js';
import { blocked } from '../services/blocklist.js';
import { ownCompany } from '../services/conduct.js';
import { newCode, sendCode, wrongCode } from '../services/sms.js';
import { describeEntries, invoiceView, payDayFor, trustOf } from '../services/money.js';
import { ratesOn } from '../services/rates.js';
import { countDetailView } from '../services/details.js';
import { confirmPassword } from '../services/signin.js';
import { expireSubmissions, offerFor, visibleJobs } from '../services/referrals.js';
import { flaggedBank, flaggedPan } from '../services/signals-submission.js';
import { intake, personBody } from './public.js';

export const partnerRouter = Router();
partnerRouter.use(signedIn('partner'));

// ---- profile ---------------------------------------------------------------------
const bankView = (b) => b && { holder: b.holder, last4: b.last4, ifsc: b.ifsc, status: b.status, usableFrom: b.usableFrom };

partnerRouter.get('/profile', async (req, res) => {
  const p = req.partner;
  const accounts = await db.partnerBankAccount.findMany({ where: { partnerId: p.id, status: { in: ['PENDING', 'CHECKED', 'VERIFIED'] } }, orderBy: { createdAt: 'desc' } });
  const trust = await trustOf(db, p);
  const rates = await ratesOn(db);
  res.json({
    code: p.code, role: p.role, name: p.name, dob: p.dob, phone: p.phone, email: p.email, city: p.city, status: p.status, statusNote: p.status === 'REJECTED' ? p.statusNote : null,
    panLast4: p.panLast4, gstin: p.gstin, photo: !!p.photoId, referralLink: p.role === 'CR' && p.status === 'ACTIVE' ? `${config.appUrl}/r/${p.referralCode}` : null, verifyLink: `${config.appUrl}/verify/${p.code}`,
    bank: { current: bankView(accounts.find((a) => a.status === 'VERIFIED')), waiting: bankView(accounts.find((a) => a.status !== 'VERIFIED')), holdDays: policy.bankHoldDays },
    trust: { level: trust.level, holdDays: trust.holdDays, clean: trust.clean, next: trust.next }, twoStep: !!req.user.mfaEnabledAt,
    shares: { sourcing: rates.FR_SOURCING, fullCycle: rates.FR_FULL_CYCLE, corporate: rates.CORPORATE, forward: policy.forwardBp, forwardDays: policy.forwardDays, slabs: policy.slabs.filter((x) => x.addBp).map((x, i) => ({ from: policy.slabs[i].upTo + 1, addBp: x.addBp })) },
  });
});

partnerRouter.post('/profile/photo', limit('photo', 10, 60), upload.single('file'), async (req, res) => {
  if (req.partner.status !== 'PENDING') throw conflict('Your photo is already verified.');
  const file = await storeFile(req.file, PHOTO, req.user.id, req.ctx);
  try {
    await change(async (tx) => {
      const f = await tx.storedFile.create({ data: file });
      // Checked again here, so a photo cannot be swapped just after staff verified it.
      const { count } = await tx.partner.updateMany({ where: { id: req.partner.id, status: 'PENDING' }, data: { photoId: f.id } });
      if (!count) throw conflict('Your photo is already verified.');
      await audit(tx, req.ctx, 'Photo added', 'Partner', req.partner.id);
    });
  } catch (err) {
    await discardFile(file);
    throw err;
  }
  res.status(201).json({ ok: true });
});

partnerRouter.put('/profile/tax', limit('tax', 10, 60), async (req, res) => {
  const p = req.partner;
  if (p.panHash && p.status !== 'PENDING') throw conflict('Your tax details are verified. Contact TeamLink to change them.');
  const d = parse(z.object({ pan, gstin: optGstin }), req.body);
  if (d.gstin && d.gstin.slice(2, 12) !== d.pan) throw bad('This GSTIN does not belong to this PAN.', 'gstin');
  const panHash = lookupHash('pan', d.pan);
  const taken = () => conflict('This PAN is already registered. Contact TeamLink.', { field: 'pan' });
  const refused = await change(async (tx) => {
    if (p.panHash && (await tx.partner.findUnique({ where: { id: p.id } })).status !== 'PENDING') throw conflict('Your tax details are verified. Contact TeamLink to change them.');
    if (await flaggedPan(tx, req.ctx, p, panHash)) return true;
    if (await tx.partner.findFirst({ where: { panHash, NOT: { id: p.id } } })) throw taken();
    const employee = await staffMatch(tx, { panHash });
    if (employee) {
      await signal(tx, req.ctx, { code: 'STAFF_CONTACT', partnerId: p.id, key: panHash.slice(0, 16), evidence: `${p.code} tried to use the PAN of ${employee}` });
      return true;
    }
    if (await blocked(tx, 'PAN', panHash)) {
      await signal(tx, req.ctx, { code: 'BLOCKED_BACK', partnerId: p.id, key: 'pan', evidence: `${p.code} entered the PAN of a removed partner` });
      return true;
    }
    await tx.partner.update({ where: { id: p.id }, data: { panEnc: encrypt(d.pan), panHash, panLast4: d.pan.slice(-4), gstin: d.gstin ?? null, gstRegistered: !!d.gstin, panCheckedAt: null, panCheckedById: null } });
    await audit(tx, req.ctx, 'Tax details saved', 'Partner', p.id, `PAN ending ${d.pan.slice(-4)}${d.gstin ? ', with a GSTIN' : ''}`);
    return false;
  });
  if (refused) throw taken();
  res.json({ ok: true });
});

partnerRouter.post('/profile/bank', limit('bank', 10, 60), async (req, res) => {
  const p = req.partner;
  const d = parse(z.object({ holder: text('the account holder name'), account, accountAgain: account, ifsc, password: z.string({ error: 'Enter your password.' }).max(200), code: optText(10) }), req.body);
  if (d.account !== d.accountAgain) throw bad('The two account numbers are different.', 'accountAgain');
  await confirmPassword(req, d.password);
  const accountHash = lookupHash('bank', d.account);
  const last4 = d.account.slice(-4);
  // The alert is saved first, then the account is refused.
  const { refused, message, wrong } = await change(async (tx) => {
    if (await flaggedBank(tx, req.ctx, p, { accountHash, last4 }) || await bankProblem(tx, req.ctx, p, { accountHash, last4 })) return { refused: true };
    const changing = await tx.partnerBankAccount.findFirst({ where: { partnerId: p.id, status: 'VERIFIED' } });
    if (changing?.accountHash === accountHash) throw conflict('This is already your bank account.', { field: 'account' });
    if (changing && smsOn()) { // R-30: the phone already on record must agree to this exact account
      const about = { purpose: 'BANK', phoneKey: p.phoneKey, subject: `${accountHash}:${d.ifsc}` };
      if (!d.code) return { message: await newCode(tx, req.ctx, { ...about, partnerId: p.id, about: last4 }) };
      const problem = await wrongCode(tx, about, d.code);
      if (problem) return { wrong: problem };
    }
    await tx.partnerBankAccount.updateMany({ where: { partnerId: p.id, status: { in: ['PENDING', 'CHECKED'] } }, data: { status: 'REPLACED' } });
    const row = await tx.partnerBankAccount.create({ data: { partnerId: p.id, holder: d.holder, accountEnc: encrypt(d.account), accountHash, last4, ifsc: d.ifsc } });
    await audit(tx, req.ctx, changing ? 'Bank account change requested' : 'Bank account submitted', 'Partner', p.id, `Ending ${last4}, ${d.ifsc}`);
    if (changing) await signal(tx, req.ctx, { code: 'BANK_CHANGED', partnerId: p.id, key: row.id, evidence: `From ending ${changing.last4} to ending ${last4}` });
    if (changing) await mailBankRequested(tx, row);
    return {};
  });
  if (wrong) throw wrong;
  if (message) return res.status(202).json(await sendCode(message));
  if (refused) throw conflict('This bank account cannot be used. Use an account in your own name, or contact TeamLink.', { field: 'account' });
  return res.status(201).json({ ok: true });
});

// ---- home ----------------------------------------------------------------------------
partnerRouter.get('/home', async (req, res) => {
  const partnerId = req.partner.id;
  const [stages, waiting, leads, entries, bank, notices] = await Promise.all([
    db.application.groupBy({ by: ['stage'], where: { partnerId }, _count: true }),
    db.submission.count({ where: { partnerId, outcome: { in: ['WAITING', 'REVIEW'] } } }),
    db.clientLead.groupBy({ by: ['status'], where: { partnerId }, _count: true }),
    describeEntries(db, { partnerId }),
    db.partnerBankAccount.count({ where: { partnerId, status: { in: ['PENDING', 'CHECKED', 'VERIFIED'] } } }),
    db.partnerNotice.findMany({ where: { partnerId, repliedAt: null }, orderBy: { createdAt: 'desc' } }),
  ]);
  const sum = (...states) => entries.filter((e) => states.includes(e.state)).reduce((n, e) => n + e.amount, 0);
  res.json({
    status: req.partner.status, needs: { tax: !req.partner.panHash, bank: !bank, photo: !req.partner.photoId },
    stages: { WAITING: waiting, ...Object.fromEntries(stages.map((s) => [s.stage, s._count])) }, leads: Object.fromEntries(leads.map((l) => [l.status, l._count])),
    money: { waiting: sum('WAITING'), ready: sum('READY', 'IN_PAYOUT', 'DEDUCT'), paid: sum('PAID') }, trust: await trustOf(db, req.partner),
    notices: notices.map((n) => ({ id: n.id, text: n.text, replyBy: n.replyBy })),
  });
});
partnerRouter.post('/notices/:id/reply', async (req, res) => {
  const d = parse(z.object({ reply: text('your reply', 1000, 5) }), req.body);
  await change(async (tx) => {
    const { count } = await tx.partnerNotice.updateMany({ where: { id: req.params.id, partnerId: req.partner.id, repliedAt: null }, data: { reply: d.reply, repliedAt: new Date() } });
    if (!count) throw notFound();
    await audit(tx, req.ctx, 'Partner replied to a notice', 'Partner', req.partner.id, textMark(d.reply));
  });
  res.json({ ok: true });
});

// ---- jobs and candidates ------------------------------------------------------------------
const SENDERS = ['FR', 'CR', 'CORP'];

partnerRouter.get('/jobs', activePartner(...SENDERS), async (req, res) => {
  const jobs = await db.requirement.findMany({ where: visibleJobs(req.partner), include: { client: { include: { agreements: { where: { status: 'APPROVED' }, orderBy: { version: 'desc' }, take: 1 } } } }, orderBy: { createdAt: 'desc' }, take: 200 });
  const rates = await ratesOn(db);
  // The amount in rupees, never the client's name or the fee percent behind it.
  res.json(jobs.map((j) => {
    const offer = offerFor(req.partner.role, j, j.client.agreements[0], rates);
    return { id: j.id, code: j.code, title: j.title, department: j.department, location: j.location, experience: j.experience, ctcFrom: j.ctcFrom, ctcTo: j.ctcTo, hasDetails: !!j.description, openings: j.openings, estimate: offer.estimate, replacementDays: offer.replacementDays };
  }));
});

// The full description is opened one job at a time, and counted.
partnerRouter.get('/jobs/:id', activePartner(...SENDERS), async (req, res) => {
  const job = await db.requirement.findFirst({ where: { id: req.params.id, ...visibleJobs(req.partner) } });
  if (!job) throw notFound('This job is not available to you.');
  await change((tx) => countDetailView(tx, req.partner.id, job.id));
  res.json({ id: job.id, title: job.title, description: job.description });
});

const referral = z.object({
  ...personBody, note: optText(500), accept: yes('Accept the amount and the terms first.'),
  spoken: yes('Confirm that you spoke to this person and took no money.'),
});
partnerRouter.post('/referrals', activePartner(...SENDERS), limit('referral', 60, 60), upload.single('file'), async (req, res) => {
  const d = parse(referral, req.body);
  if (!req.file && req.partner.role !== 'CR') throw bad(RESUME.message, 'file');
  const file = req.file ? await storeFile(req.file, RESUME, req.user.id, req.ctx) : null;
  const { submission } = await intake(req.ctx, req.partner, d.jobId, d, file);
  res.status(201).json({ code: submission.code, message: 'Received. This candidate becomes yours when they say yes to TeamLink.' });
});

const STATUS = { NEW: 'Agreed, TeamLink will call', SCREENING: 'Screening', INTERVIEW: 'With the client', SELECTED: 'Selected', JOINED: 'Joined', LEFT: 'Left', REJECTED: 'Not selected' };
const PENDING = { WAITING: "Waiting for the candidate's yes", REVIEW: 'Being checked', EXPIRED: 'No answer in 72 hours', REFUSED: 'Candidate said no', DUPLICATE: 'Not credited', BLOCKED: 'Not accepted', ACCEPTED: 'Not credited' };
partnerRouter.get('/referrals', activePartner(...SENDERS), async (req, res) => {
  const partnerId = req.partner.id;
  await change((tx) => expireSubmissions(tx));
  const rows = await db.submission.findMany({ where: { partnerId }, include: { requirement: { include: { client: true } } }, orderBy: { createdAt: 'desc' }, take: 500 });
  // By candidate and job, so a candidate moved by a dispute shows for the right partner.
  const apps = await db.application.findMany({ where: { partnerId } });
  const open = new Set((await db.dispute.findMany({ where: { partnerId, status: { in: ['OPEN', 'APPEALED'] } } })).map((d) => d.submissionId));
  const since = addDays(new Date(), -policy.disputeWindowDays);
  res.json(rows.map((s) => {
    const a = apps.find((x) => x.requirementId === s.requirementId && x.candidateId === s.candidateId);
    return {
      id: s.id, code: s.code, name: s.name, job: s.requirement.title, sentAt: s.acceptedAt, estimate: s.estimate, replacementDays: s.replacementDays, stage: a?.stage ?? null,
      client: a && ['INTERVIEW', 'SELECTED', 'JOINED', 'LEFT'].includes(a.stage) ? s.requirement.client.name : null, // shown once the client has shortlisted
      status: a ? STATUS[a.stage] : open.has(s.id) ? 'Dispute open' : PENDING[s.outcome], waiting: !a && ['WAITING', 'REVIEW'].includes(s.outcome),
      canDispute: !a && ['DUPLICATE', 'ACCEPTED'].includes(s.outcome) && !open.has(s.id) && s.createdAt > since,
    };
  }));
});

// ---- client leads ----------------------------------------------------------------------------
const lead = z.object({
  companyName: text("the company's legal name", 160), pan: optPan, gstin: optGstin, domain: text('the company website', 120), contactName: text('the decision maker'), phone, email: optEmail, city: optText(80), relationship: text('how you know them', 500, 5),
});
partnerRouter.post('/leads', activePartner('CAP'), limit('lead', 30, 60), async (req, res) => {
  const d = parse(lead, req.body);
  if (!domainKey(d.domain)) throw bad('Enter the company website, like example.com.', 'domain');
  if (await change((tx) => ownCompany(tx, req.ctx, req.partner, d))) throw conflict('You, or a relative, work for this company, so you cannot introduce it.');
  const row = await change((tx) => createLead(tx, req.ctx, req.partner, d));
  if (row.refused) throw row.refused;
  res.status(201).json({ code: row.code, message: 'Received. TeamLink will decide within 5 working days.' });
});

partnerRouter.get('/leads', activePartner('CAP'), async (req, res) => {
  await change((tx) => expireLeads(tx));
  const rows = await db.clientLead.findMany({ where: { partnerId: req.partner.id }, include: { client: true }, orderBy: { createdAt: 'desc' }, take: 500 });
  const clientIds = rows.map((r) => r.clientId).filter(Boolean);
  const [claims, joined, disputes] = await Promise.all([
    db.ownershipClaim.findMany({ where: { partnerId: req.partner.id, subjectType: 'CLIENT', status: 'ACTIVE' } }),
    db.application.findMany({ where: { capPartnerId: req.partner.id, requirement: { clientId: { in: clientIds } } }, select: { requirement: { select: { clientId: true } } } }),
    db.dispute.findMany({ where: { partnerId: req.partner.id, status: { in: ['OPEN', 'APPEALED'] } } }),
  ]);
  const until = new Map(claims.map((c) => [c.subjectId, c.endsAt]));
  res.json(rows.map((r) => ({
    id: r.id, code: r.code, companyName: r.companyName, contactName: r.contactName, createdAt: r.createdAt, status: r.status, protectedUntil: (r.client && until.get(headOf(r.client))) ?? null, decideBy: r.status === 'SUBMITTED' ? decideBy(r.createdAt) : null,
    meetingBy: r.status === 'ACCEPTED' && !r.meetingOn ? addDays(r.reviewedAt, policy.leadMeetingDays) : null,
    joinings: joined.filter((j) => j.requirement.clientId === r.clientId).length, canDispute: r.status === 'REJECTED' && r.closedAt > addDays(new Date(), -policy.disputeWindowDays) && !disputes.some((d) => d.leadId === r.id),
  })));
});

// ---- chasing client payments ----------------------------------------------------------------------
partnerRouter.get('/invoices', activePartner('CAP'), async (req, res) => {
  const claims = await db.ownershipClaim.findMany({ where: { partnerId: req.partner.id, subjectType: 'CLIENT', status: 'ACTIVE' } });
  const rows = await db.clientInvoice.findMany({ where: { client: { OR: claims.map((c) => inGroup(c.subjectId)) } }, include: { client: true, payments: true, credits: true, followUps: { orderBy: { doneOn: 'desc' } } }, orderBy: { dueOn: 'asc' } });
  res.json(rows.map((i) => {
    const { due } = invoiceView(i);
    const late = Math.round((today() - i.dueOn) / 86_400_000);
    const dates = policy.followUpDays.map((n) => addDays(i.dueOn, n));
    const mine = i.followUps.filter((f) => f.partnerId === req.partner.id);
    const next = due > 0 ? dates.find((d, n) => !mine.some((f) => f.doneOn >= d && (n === dates.length - 1 || f.doneOn < dates[n + 1])) && d >= addDays(today(), -14)) : null;
    return { id: i.id, number: i.number, client: i.client.name, total: i.total, due, dueOn: i.dueOn, daysLate: due > 0 ? Math.max(0, late) : 0, next: next ?? null, chasedBy: due > 0 ? chasedBy(i) : null, followUps: mine.map((f) => ({ how: f.how, outcome: f.outcome, doneOn: f.doneOn })) };
  }));
});
// Only what was said. Money is never recorded here: it counts when it reaches TeamLink's bank account.
partnerRouter.post('/invoices/:id/follow-ups', activePartner('CAP'), async (req, res) => {
  const d = parse(z.strictObject({ how: z.enum(['CALL', 'EMAIL', 'VISIT'], { error: 'Choose how you contacted them.' }), outcome: text('what the client said, and who you spoke to', 500, 10) }, { error: (e) => (e.code === 'unrecognized_keys' ? 'Only the contact and its result can be recorded. Payments are taken from the bank statement.' : undefined) }), req.body);
  await change((tx) => recordFollowUp(tx, req.ctx, req.partner, req.params.id, d));
  res.status(201).json({ ok: true });
});

// ---- disputes ------------------------------------------------------------------------------------
// The first answer in 7 days, an appeal in 15 working days (R-36).
export const answerBy = (d) => ({ OPEN: addDays(dayOf(d.createdAt), policy.disputeAnswerDays), APPEALED: d.appealedAt && addWorkingDays(dayOf(d.appealedAt), policy.appealWorkingDays) })[d.status] ?? null;
partnerRouter.post('/disputes', everActive, limit('dispute', 10, 60), async (req, res) => {
  const d = parse(z.object({ submissionId: id.optional(), leadId: id.optional(), reason: text('why you should be credited', 1000, 10) }), req.body);
  const partnerId = req.partner.id;
  await change(async (tx) => {
    let subject;
    if (d.submissionId) {
      const s = await tx.submission.findFirst({ where: { id: d.submissionId, partnerId, outcome: { in: ['DUPLICATE', 'ACCEPTED'] } } });
      if (!s || await tx.application.findFirst({ where: { partnerId, candidateId: s.candidateId, requirementId: s.requirementId } })) throw notFound();
      if (s.createdAt < addDays(new Date(), -policy.disputeWindowDays)) throw conflict(`Disputes must be raised within ${policy.disputeWindowDays} days.`);
      subject = { subjectType: 'CANDIDATE', subjectId: s.candidateId };
    } else {
      const l = d.leadId && await tx.clientLead.findFirst({ where: { id: d.leadId, partnerId, status: 'REJECTED' } });
      if (!l) throw notFound();
      if (l.closedAt < addDays(new Date(), -policy.disputeWindowDays)) throw conflict(`Disputes must be raised within ${policy.disputeWindowDays} days.`);
      subject = l.clientId && { subjectType: 'CLIENT', subjectId: await headId(tx, l.clientId) };
    }
    if (await tx.dispute.findFirst({ where: { partnerId, status: { in: ['OPEN', 'APPEALED'] }, submissionId: d.submissionId ?? null, leadId: d.leadId ?? null } })) throw conflict('You already have an open dispute for this.');
    const claim = subject && await tx.ownershipClaim.findFirst({ where: { ...subject, status: { in: ['PENDING', 'ACTIVE'] }, NOT: { partnerId } } });
    const row = await tx.dispute.create({ data: { code: await nextCode(tx, 'dispute', 'DSP', 4), partnerId, claimId: claim?.id, submissionId: d.submissionId, leadId: d.submissionId ? null : d.leadId, reason: d.reason } });
    await audit(tx, req.ctx, 'Dispute raised', 'Dispute', row.id, row.code);
  });
  res.status(201).json({ message: `Your dispute was sent. TeamLink will answer in writing within ${policy.disputeAnswerDays} days.` });
});

partnerRouter.get('/disputes', async (req, res) => {
  const rows = await db.dispute.findMany({ where: { partnerId: req.partner.id }, orderBy: { createdAt: 'desc' } });
  res.json(rows.map((d) => ({ id: d.id, code: d.code, reason: d.reason, status: d.status, resolution: d.resolution, createdAt: d.createdAt, answerBy: answerBy(d), canAppeal: d.status === 'REJECTED' && !d.appealedAt && d.resolvedAt > addDays(new Date(), -policy.disputeWindowDays) })));
});
partnerRouter.post('/disputes/:id/appeal', everActive, async (req, res) => {
  const { appeal } = parse(z.object({ appeal: text('why the decision is wrong', 1000, 10) }), req.body);
  await change(async (tx) => {
    const { count } = await tx.dispute.updateMany({ where: { id: req.params.id, partnerId: req.partner.id, status: 'REJECTED', appealedAt: null, resolvedAt: { gt: addDays(new Date(), -policy.disputeWindowDays) } }, data: { status: 'APPEALED', appeal, appealedAt: new Date() } });
    if (!count) throw notFound('This decision can no longer be appealed.');
    await audit(tx, req.ctx, 'Dispute appealed', 'Dispute', req.params.id, textMark(appeal));
  });
  res.json({ ok: true });
});

// ---- earnings ----------------------------------------------------------------------------------------
partnerRouter.get('/earnings', everActive, async (req, res) => {
  const partnerId = req.partner.id;
  const isCap = req.partner.role === 'CAP';
  const [entries, payouts] = await Promise.all([
    describeEntries(db, { partnerId }),
    db.payout.findMany({ where: { partnerId, NOT: { status: 'CANCELLED' } }, include: { bankAccount: true, run: true }, orderBy: { createdAt: 'desc' } }),
  ]);
  res.json({
    entries: entries.map((e) => ({
      id: e.id, type: e.type, amount: e.amount, state: e.state, rateBp: e.rateBp, netFee: e.netFee, receivedOn: e.receivedOn, holdUntil: e.holdUntil, payDay: ['WAITING', 'READY'].includes(e.state) && e.amount > 0 ? payDayFor(e.eligibleOn) : null,
      reasons: e.reasons.map((r) => (['FROZEN', 'DISPUTE', 'SECOND', 'TEST', 'CASE', 'CLIENT_LINK'].includes(r) ? 'REVIEW' : r)),
      // A client partner learns that a joining happened, not who joined.
      label: isCap ? `${e.application.requirement.client.name}: ${e.application.requirement.title}` : `${e.application.candidate.name}: ${e.application.requirement.title}`,
    })),
    payouts: payouts.map((p) => ({ id: p.id, number: p.number, gross: p.gross, gst: p.gst, tds: p.tds, net: p.net, status: p.status, runOn: p.run.runOn, paidOn: p.paidOn, reference: p.reference, account: p.bankAccount.last4 })),
  });
});
