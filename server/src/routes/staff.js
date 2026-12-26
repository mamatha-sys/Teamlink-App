// Staff screens. Each route names the roles that may use it; the services hold the rules.
import { Router } from 'express';
import { config, policy } from '../config.js';
import { change, db, nextCode } from '../db.js';
import { audit, textMark, verifyChain } from '../lib/audit.js';
import { decrypt, lookupHash, tempPassword } from '../lib/crypto.js';
import { toCsv } from '../lib/csv.js';
import { addDays, later, parseDay, today, ymd } from '../lib/dates.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { discardFile, PROOF, sendFile, SIGNED, storeFile, upload } from '../lib/files.js';
import { companyKey, domainKey, emailKey, phoneKey } from '../lib/normalize.js';
import { bool, count, day, email, id, money, optDay, optEmail, optGstin, optMoney, optPan, optText, parse, percent, phone, text, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { assignCalls, openCall } from '../services/calls.js';
import { acceptLead, clientMatches, decideAgreement, expireLeads, giveNotice, missedQuarters, panOfGstin, progressLead, proposeAgreement } from '../services/clients.js';
import { positionReviews, TEAMLINK } from '../services/forward.js';
import { decideBy, governmentPan, leadHints } from '../services/client-groups.js';
import { notify, riskOf, signal, SIGNALS, staffMatch } from '../services/fraud.js';
import { mailBankChanged, mailPartnerDecided } from '../services/mail.js';
import { checkJobShare, proposeRate } from '../services/rates.js';
import { hideReporter } from '../services/conduct.js';
import { appealDue, BREACHES, decideCase, liftSuspensions } from '../services/penalties.js';
import {
  approveCredit, approveRun, CREDIT_KINDS, describeEntries, holdBack, invoiceView, matchPayment, partnerBlocks, payPayout, prepareRun, raiseInvoice, recordLeaving, recordPayment, removePayout, requestCredit, runFile, trustOf,
} from '../services/money.js';
import { confirmGuarantee, expireSubmissions, moveStage, NEXT, recordCall, recordJoining, resolveDispute, reviewSubmission } from '../services/referrals.js';
import { saveAccountCheck, savePanCheck } from '../services/nameChecks.js';
import { checkDue, noteUnfinished } from '../services/monthly.js';
import { openChecks } from '../services/moneychecks.js';
import { endSessions } from '../services/sessions.js';
import { openStaffAlerts } from '../services/signals-outcome.js';
import { autoConsentLink, consentLinkFor } from '../services/sms.js';
import { confirmPassword } from '../services/signin.js';
import { hashPassword } from './auth.js';
import { conductQueues } from './conduct.js';
import { answerBy } from './partner.js';

export const staffRouter = Router();
staffRouter.use(signedIn('staff'));

const FOUNDER = allow('SUPER_ADMIN');
const HIRING = allow('SUPER_ADMIN', 'RECRUITER');
const MONEY = allow('SUPER_ADMIN', 'FINANCE');
const FRAUD = allow('SUPER_ADMIN', 'FRAUD_REVIEWER');
const note = (label, min = 3) => text(label, 500, min);
const ok = (res, extra = {}) => res.json({ ok: true, ...extra });

async function names(ids) {
  const users = await db.user.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean))] } }, select: { id: true, name: true } });
  const map = new Map(users.map((u) => [u.id, u.name]));
  return (userId) => map.get(userId) ?? null;
}
const partnerRef = (p) => p && { id: p.id, code: p.code, name: p.name, role: p.role };
const maskGstin = (g) => g && `${g.slice(0, 2)}••••••••••${g.slice(-3)}`; // the middle is the PAN
const signalView = (s) => ({ id: s.id, title: SIGNALS[s.code][0], points: s.points, evidence: s.evidence, createdAt: s.createdAt });

// ---- founder dashboard -------------------------------------------------------------
staffRouter.get('/dashboard', async (req, res) => {
  await change(async (tx) => { await expireSubmissions(tx); await expireLeads(tx); await liftSuspensions(tx); await assignCalls(tx); });
  const monthStart = new Date(`${ymd(today()).slice(0, 7)}-01T00:00:00Z`);
  const [stages, partners, waiting, reviews, leads, agreements, calls, guarantees, disputes, cases, banks, match, credits, runs, toPay, joinings, signals] = await Promise.all([
    db.application.groupBy({ by: ['stage'], _count: true }),
    db.partner.groupBy({ by: ['role', 'status'], _count: true }),
    db.submission.count({ where: { outcome: 'WAITING' } }),
    db.submission.count({ where: { outcome: 'REVIEW' } }),
    db.clientLead.count({ where: { status: 'SUBMITTED' } }),
    db.clientAgreement.count({ where: { status: 'DRAFT' } }),
    db.ownershipClaim.count({ where: { status: 'PENDING', subjectType: 'CANDIDATE', ...(req.user.role === 'RECRUITER' ? { calls: { some: openCall({ recruiterId: req.user.id }) } } : {}) } }),
    db.application.count({ where: { OR: [{ stage: 'JOINED' }, { stage: 'LEFT', leftOn: { gte: db.application.fields.guaranteeEnd } }], guaranteeEnd: { lte: today() }, guaranteeConfirmedAt: null } }),
    db.dispute.count({ where: { status: { in: ['OPEN', 'APPEALED'] } } }),
    db.fraudCase.count({ where: { status: 'OPEN' } }),
    db.partnerBankAccount.groupBy({ by: ['status'], where: { status: { in: ['PENDING', 'CHECKED'] } }, _count: true }),
    db.clientPayment.count({ where: { matchedAt: null } }),
    db.creditNote.count({ where: { approvedAt: null } }),
    db.payoutRun.count({ where: { status: 'PREPARED' } }),
    db.payout.count({ where: { status: 'APPROVED' } }),
    db.application.count({ where: { joiningDate: { gte: monthStart } } }),
    db.fraudSignal.findMany({ orderBy: { createdAt: 'desc' }, take: 6, include: { partner: true } }),
  ]);
  const bank = (status) => banks.find((b) => b.status === status)?._count ?? 0;
  const out = {
    stages: { WAITING: waiting, ...Object.fromEntries(stages.map((s) => [s.stage, s._count])) },
    partners: partners.map((p) => ({ role: p.role, status: p.status, count: p._count })),
    joiningsThisMonth: joinings,
    queues: {
      partners: partners.filter((p) => p.status === 'PENDING').reduce((n, p) => n + p._count, 0), leads, agreements, reviews, calls, guarantees, disputes, cases,
      banksToCheck: bank('PENDING'), banksToApprove: bank('CHECKED'), positions: (await positionReviews(db, req.user.id)).length, match, credits, runs, toPay, ...await conductQueues(),
      endings: await db.partnerEnding.count({ where: { status: 'DRAFT' } }),
    },
  };
  if (req.user.role === 'SUPER_ADMIN') out.queues.staffAlerts = await db.staffAlert.count({ where: openStaffAlerts(req.user) });
  if (req.user.role === 'SUPER_ADMIN') out.virusScanOff = !config.clamd.host;
  if (['SUPER_ADMIN', 'FRAUD_REVIEWER'].includes(req.user.role)) out.signals = signals.map((s) => ({ ...signalView(s), partner: partnerRef(s.partner) }));
  if (['SUPER_ADMIN', 'FINANCE'].includes(req.user.role)) {
    const [entries, invoices, paid] = await Promise.all([
      describeEntries(db), db.clientInvoice.findMany({ include: { payments: true, credits: true } }), db.payout.aggregate({ where: { status: 'PAID', paidOn: { gte: monthStart } }, _sum: { gross: true } }),
    ]);
    const sum = (...st) => entries.filter((e) => st.includes(e.state)).reduce((n, e) => n + e.amount, 0);
    out.queues.moneyChecks = await openChecks(db);
    out.money = {
      clientDue: invoices.reduce((n, i) => n + invoiceView(i).due, 0), waiting: sum('WAITING'), ready: sum('READY'), inPayout: sum('IN_PAYOUT'), toRecover: -sum('DEDUCT'), paidThisMonth: paid._sum.gross ?? 0,
    };
  }
  if (req.user.role === 'SUPER_ADMIN') out.monthlyCheck = await checkDue(db);
  res.json(out);
});

// ---- partners -------------------------------------------------------------------------
staffRouter.get('/partners', async (req, res) => {
  const rows = await db.partner.findMany({ where: { NOT: { code: TEAMLINK } }, orderBy: { createdAt: 'desc' }, include: { _count: { select: { submissions: true, leads: true } }, cases: { where: { status: 'OPEN' } }, notices: { orderBy: { createdAt: 'desc' } }, bankAccounts: { where: { status: { in: ['PENDING', 'CHECKED', 'VERIFIED'] } } } } });
  res.json(await Promise.all(rows.map(async (p) => ({
    ...partnerRef(p), isTest: p.isTest, dob: p.dob, phone: p.phone, phoneVerified: !!p.phoneVerifiedAt, email: p.email, city: p.city, status: p.status, statusNote: p.statusNote, gstin: maskGstin(p.gstin), panLast4: p.panLast4, panChecked: !!p.panCheckedAt, photoId: p.photoId, tdsBp: p.tdsBp, createdAt: p.createdAt,
    referrals: p._count.submissions, leads: p._count.leads, openCase: p.cases[0]?.code ?? null, risk: await riskOf(db, p.id), trust: await trustOf(db, p), missing: missing(p),
    bank: p.bankAccounts.map((b) => ({ id: b.id, holder: b.holder, last4: b.last4, ifsc: b.ifsc, status: b.status, usableFrom: b.usableFrom, nameAtBank: b.nameAtBank, forNominee: b.forNominee, iChecked: [b.checkedById, b.enteredById].includes(req.user.id) })),
    notices: p.notices.map((n) => ({ id: n.id, text: n.text, replyBy: n.replyBy, reply: n.reply, createdAt: n.createdAt })),
  }))));
});

// Everything that must be true before a partner can start (R-02).
const missing = (p) => [
  !p.photoId && 'photo', !p.panHash ? 'PAN' : !p.panCheckedAt && 'PAN check', !p.bankAccounts.some((b) => b.status === 'VERIFIED') && 'approved bank account',
].filter(Boolean);

staffRouter.post('/partners/:id/status', FOUNDER, async (req, res) => {
  const d = parse(z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'REJECTED']), note: optText() }), req.body);
  await change(async (tx) => {
    const p = await tx.partner.findUnique({ where: { id: req.params.id }, include: { bankAccounts: true } });
    if (!p) throw notFound();
    const allowed = { PENDING: ['ACTIVE', 'REJECTED'], ACTIVE: ['SUSPENDED'], SUSPENDED: ['ACTIVE'], REJECTED: [], REMOVED: [], ENDED: [] };
    if (p.suspendedUntil > today()) throw conflict(`This suspension comes from a fraud decision and ends on ${ymd(p.suspendedUntil)}. Only an appeal can end it sooner.`);
    if (!allowed[p.status].includes(d.status)) throw conflict(`A ${p.status.toLowerCase()} partner cannot become ${d.status.toLowerCase()}.`);
    const lacks = missing(p);
    if (p.status === 'PENDING' && d.status === 'ACTIVE' && lacks.length) throw conflict(`Still missing: ${lacks.join(', ')}.`);
    if (d.status !== 'ACTIVE' && !d.note) throw bad('Say why.', 'note');
    await tx.partner.update({ where: { id: p.id }, data: { status: d.status, statusNote: d.note ?? null, ...(d.status === 'ACTIVE' && !p.verifiedAt ? { verifiedAt: new Date(), verifiedById: req.user.id } : {}) } });
    await audit(tx, req.ctx, `Partner ${d.status.toLowerCase()}`, 'Partner', p.id, `${p.code}${d.note ? `: ${d.note}` : ''}`);
    if (p.status === 'PENDING') await mailPartnerDecided(tx, p.id, d.status === 'ACTIVE');
  });
  ok(res);
});
staffRouter.post('/partners/:id/notices', FRAUD, async (req, res) => {
  const d = parse(z.object({ text: text('the notice: what happened, and what is on hold', 1000, 10) }), req.body);
  await change(async (tx) => {
    const p = await tx.partner.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound();
    await hideReporter(tx, p.id, d.text, 'text');
    await notify(tx, req.ctx, p.id, d.text);
    await audit(tx, req.ctx, 'Notice sent to partner', 'Partner', p.id, `${p.code}: ${textMark(d.text)}`);
  });
  res.status(201).json({ ok: true });
});

// Showing a PAN or a full account number is itself recorded.
staffRouter.post('/partners/:id/pan', MONEY, async (req, res) => {
  const p = await db.partner.findUnique({ where: { id: req.params.id } });
  if (!p?.panEnc) throw notFound('No PAN on this partner.');
  await change((tx) => audit(tx, req.ctx, 'PAN viewed', 'Partner', p.id, p.code));
  res.json({ pan: decrypt(p.panEnc), gstin: p.gstin });
});

// The name on the income tax portal must be the partner's name.
staffRouter.post('/partners/:id/pan-check', MONEY, async (req, res) => {
  const d = parse(z.object({ nameOnPan: text('the name shown on the income tax portal') }), req.body);
  await change((tx) => savePanCheck(tx, req.ctx, req.params.id, { status: 'FOUND', name: d.nameOnPan, typed: true }));
  ok(res);
});

staffRouter.post('/partners/:id/tds', FOUNDER, async (req, res) => {
  const d = parse(z.object({ percent: z.coerce.number({ error: 'Enter the TDS percent.' }).min(0).max(30), reason: note('why') }), req.body);
  await change(async (tx) => {
    const p = await tx.partner.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound();
    await proposeRate(tx, req.ctx, { key: 'TDS', subjectId: p.id, label: `TDS for ${p.code} ${p.name}`, oldBp: p.tdsBp, newBp: Math.round(d.percent * 100), reason: d.reason });
  });
  ok(res);
});

staffRouter.post('/bank-accounts/:id/account', MONEY, async (req, res) => {
  const b = await db.partnerBankAccount.findUnique({ where: { id: req.params.id }, include: { partner: true } });
  if (!b) throw notFound();
  await change((tx) => audit(tx, req.ctx, 'Bank account viewed', 'Partner', b.partnerId, `${b.partner.code}, ending ${b.last4}`));
  res.json({ holder: b.holder, account: decrypt(b.accountEnc), ifsc: b.ifsc });
});

// Finance sends ₹1 and types the name the bank shows. A different name fails (R-02).
staffRouter.post('/bank-accounts/:id/check', MONEY, async (req, res) => {
  const d = parse(z.object({ nameAtBank: text('the name shown by the bank') }), req.body);
  const result = await change((tx) => saveAccountCheck(tx, req.ctx, req.params.id, { status: 'FOUND', name: d.nameAtBank, typed: true }));
  res.json({ matched: result !== 'DIFFERENT' });
});
staffRouter.post('/bank-accounts/:id/decide', FOUNDER, async (req, res) => {
  const d = parse(z.object({ approve: z.boolean(), note: note('what you confirmed with the partner on the phone, or why you refuse') }), req.body);
  await change(async (tx) => {
    const b = await tx.partnerBankAccount.findUnique({ where: { id: req.params.id }, include: { partner: true } });
    if (!b) throw notFound();
    if (b.status !== 'CHECKED') throw conflict('Finance must check the name at the bank first.');
    if (b.checkedById === req.user.id) throw conflict('You checked this account, so another person must decide.');
    if (b.enteredById === req.user.id) throw conflict('You entered this account, so another person must decide.');
    if (d.approve && await staffMatch(tx, { accountHash: b.accountHash })) throw conflict('This bank account belongs to an employee. Refuse it.');
    const old = d.approve && await tx.partnerBankAccount.updateMany({ where: { partnerId: b.partnerId, status: 'VERIFIED' }, data: { status: 'REPLACED' } });
    // A changed account waits, so a stolen login cannot redirect the next payment.
    const usableFrom = d.approve ? addDays(new Date(), old.count ? policy.bankHoldDays : 0) : null;
    await tx.partnerBankAccount.update({ where: { id: b.id }, data: { status: d.approve ? 'VERIFIED' : 'REJECTED', verifiedById: req.user.id, verifiedAt: new Date(), usableFrom } });
    await audit(tx, req.ctx, d.approve ? 'Bank account approved' : 'Bank account refused', 'Partner', b.partnerId, `${b.partner.code}, ending ${b.last4}: ${d.note}`);
    if (old.count) await mailBankChanged(tx, b, usableFrom);
  });
  ok(res);
});

// ---- clients, agreements and leads --------------------------------------------------------
staffRouter.get('/clients', async (req, res) => {
  const [rows, claims] = await Promise.all([
    db.client.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { requirements: true } }, agreements: { orderBy: { version: 'desc' } } } }),
    db.ownershipClaim.findMany({ where: { subjectType: 'CLIENT', status: 'ACTIVE', endsAt: { gt: new Date() } }, include: { partner: true } }),
  ]);
  const who = await names(rows.flatMap((c) => c.agreements.map((a) => a.createdById)));
  const claimOf = new Map(claims.map((c) => [c.subjectId, c]));
  res.json(await Promise.all(rows.map(async (c) => {
    const claim = claimOf.get(c.groupId ?? c.id);
    return {
      id: c.id, isTest: c.isTest, code: c.code, name: c.name, pan: c.pan, gstin: c.gstin, domain: c.domain, contactName: c.contactName, phone: c.phone, email: c.email, city: c.city, isGovernment: c.isGovernment, lastContactOn: c.lastContactOn, jobs: c._count.requirements,
      owner: claim ? { ...partnerRef(claim.partner), until: claim.endsAt, since: claim.clockStart, noticeOn: claim.noticeOn, missed: await missedQuarters(db, claim) } : null,
      agreements: c.agreements.map((a) => ({
        id: a.id, version: a.version, status: a.status, signedOn: a.signedOn, fileId: a.fileId, feeBp: a.feeBp, replacementDays: a.replacementDays, paymentDays: a.paymentDays, referralShareBp: a.referralShareBp,
        capPlan: a.capPlan, capLevel: a.capLevel, capFlatBp: a.capFlatBp, exceptionReason: a.exceptionReason, capSignatory: a.capSignatory, enteredBy: who(a.createdById), mine: a.createdById === req.user.id,
      })),
    };
  })));
});

const clientBody = z.object({
  name: text('the company name', 160), pan: optPan, gstin: optGstin, domain: optText(120), contactName: optText(120), phone: phone.optional(), email: optEmail, city: optText(80), isGovernment: bool.default(false), lastContactOn: optDay, confirmNew: bool.optional(),
});
staffRouter.post('/clients', HIRING, async (req, res) => {
  const { confirmNew, ...d } = parse(clientBody, { ...req.body, phone: req.body?.phone || undefined });
  if (d.pan && d.gstin && panOfGstin(d.gstin) !== d.pan) throw bad('This GSTIN does not belong to this PAN.', 'gstin');
  d.pan ??= panOfGstin(d.gstin);
  if (d.lastContactOn > today()) throw bad('The date is in the future.', 'lastContactOn');
  const row = await change(async (tx) => {
    const open = d.pan && await tx.clientLead.findFirst({ where: { pan: d.pan, status: 'SUBMITTED' } });
    if (open) throw conflict(`A partner already sent this company (${open.code}). Decide that lead first.`, { field: 'pan' });
    const same = await clientMatches(tx, { companyName: d.name, ...d });
    const list = same.map((c) => `${c.name} (${c.code})`).join(', ');
    if (d.pan && same.some((c) => c.pan === d.pan)) throw conflict(`A client with this PAN already exists: ${list}.`, { field: 'pan' });
    if (same.length && !confirmNew) throw conflict(`This looks like ${list}.`, { needsConfirm: true });
    const c = await tx.client.create({ data: { ...d, isGovernment: d.isGovernment || governmentPan(d.pan), lastContactOn: d.lastContactOn ?? today(), code: await nextCode(tx, 'client', 'CLI', 4), nameKey: companyKey(d.name), domain: domainKey(d.domain), phoneKey: phoneKey(d.phone) } });
    await audit(tx, req.ctx, 'Client added', 'Client', c.id, `${c.code}: ${c.name}${list ? `. Confirmed as different from ${list}` : ''}`);
    return c;
  });
  res.status(201).json({ id: row.id, code: row.code });
});

const agreementBody = z.object({
  signedOn: day('the signing date'), feePercent: percent('the fee percent'), replacementDays: count('the replacement days', 1, 365), paymentDays: count('the payment days', 0, 180), referralSharePercent: percent("the referrer's share", 0),
  capPlan: z.enum(['NONE', 'STEP', 'FLAT'], { error: "Choose the client partner's plan." }), capLevel: count('the level', 1, 3).default(1), capFlatPercent: z.preprocess((v) => (v === '' ? undefined : v), percent("the client partner's percent").optional()),
  capDisclosure: bool.default(false), capSignatory: optText(160), exceptionReason: optText(),
});
staffRouter.post('/clients/:id/agreements', allow('SUPER_ADMIN', 'RECRUITER', 'FINANCE'), upload.single('file'), async (req, res) => {
  const { feePercent, referralSharePercent, capFlatPercent, ...d } = parse(agreementBody, req.body);
  if (d.signedOn > today()) throw bad('The date is in the future.', 'signedOn');
  const terms = { ...d, feeBp: feePercent, referralShareBp: referralSharePercent, capFlatBp: d.capPlan === 'FLAT' ? capFlatPercent ?? null : null };
  const file = await storeFile(req.file, SIGNED, req.user.id, req.ctx);
  try {
    await change((tx) => proposeAgreement(tx, req.ctx, req.params.id, terms, file));
  } catch (err) {
    await discardFile(file);
    throw err;
  }
  res.status(201).json({ ok: true });
});
staffRouter.post('/agreements/:id/decide', FOUNDER, async (req, res) => {
  const d = parse(z.object({ approve: z.boolean() }), req.body);
  await change((tx) => decideAgreement(tx, req.ctx, req.params.id, d.approve));
  ok(res);
});
staffRouter.post('/clients/:id/notice', FOUNDER, async (req, res) => { await change((tx) => giveNotice(tx, req.ctx, req.params.id)); ok(res); });

staffRouter.get('/leads', HIRING, async (req, res) => {
  await change((tx) => expireLeads(tx));
  const rows = await db.clientLead.findMany({ include: { partner: true, client: true }, orderBy: { createdAt: 'desc' }, take: 500 });
  res.json(await Promise.all(rows.map(async (l) => ({
    id: l.id, code: l.code, companyName: l.companyName, pan: l.pan, gstin: l.gstin, domain: l.domain, contactName: l.contactName, phone: l.phone, email: l.email, city: l.city, relationship: l.relationship, status: l.status, reviewNote: l.reviewNote, createdAt: l.createdAt,
    protectedUntil: l.protectedUntil, meetingOn: l.meetingOn, meetingBy: l.reviewedAt && addDays(l.reviewedAt, policy.leadMeetingDays), extended: !!l.extendedAt,
    partner: partnerRef(l.partner), client: l.client && { code: l.client.code, name: l.client.name },
    matches: l.status === 'SUBMITTED' ? (await clientMatches(db, l)).map((c) => ({ id: c.id, code: c.code, name: c.name, gstin: c.gstin })) : [],
    decideBy: l.status === 'SUBMITTED' ? decideBy(l.createdAt) : null, hints: l.status === 'SUBMITTED' ? await leadHints(db, l) : [],
  }))));
});
staffRouter.post('/leads/:id/accept', FOUNDER, async (req, res) => {
  const d = parse(z.object({ clientId: id.optional(), groupWithId: id.optional(), separate: z.boolean().default(false), isGovernment: z.boolean().default(false), note: note('what you checked in TeamLink') }), req.body);
  const c = await change((tx) => acceptLead(tx, req.ctx, req.params.id, d));
  ok(res, { client: c.code });
});
staffRouter.post('/leads/:id/reject', FOUNDER, async (req, res) => {
  const d = parse(z.object({ note: note('why'), clientId: id.optional() }), req.body);
  await change(async (tx) => {
    const l = await tx.clientLead.findUnique({ where: { id: req.params.id } });
    if (!l) throw notFound();
    if (l.status !== 'SUBMITTED') throw conflict('This client lead was already decided.');
    if (d.clientId && !await tx.client.findUnique({ where: { id: d.clientId } })) throw notFound('Client not found.');
    await tx.clientLead.update({ where: { id: l.id }, data: { status: 'REJECTED', clientId: d.clientId, reviewNote: d.note, reviewedById: req.user.id, reviewedAt: new Date(), closedAt: new Date() } });
    await audit(tx, req.ctx, 'Client lead rejected', 'ClientLead', l.id, `${l.code}: ${d.note}`);
  });
  ok(res);
});

staffRouter.post('/leads/:id/progress', HIRING, async (req, res) => {
  const d = parse(z.object({ meetingOn: optDay, extend: z.boolean().default(false), note: optText() }), req.body);
  if (d.extend ? !d.note : !d.meetingOn) throw bad(d.extend ? 'Write when the proposal was sent.' : 'Pick the meeting date.', d.extend ? 'note' : 'meetingOn');
  if (d.meetingOn > today()) throw bad('The date is in the future.', 'meetingOn');
  await change((tx) => progressLead(tx, req.ctx, req.params.id, d));
  ok(res);
});

// ---- jobs --------------------------------------------------------------------------------------
staffRouter.get('/jobs', async (req, res) => {
  const rows = await db.requirement.findMany({ include: { client: { include: { agreements: { where: { status: 'APPROVED' }, orderBy: { version: 'desc' }, take: 1 } } }, shares: { include: { partner: true } }, _count: { select: { submissions: true } } }, orderBy: { createdAt: 'desc' } });
  res.json(rows.map((j) => ({
    id: j.id, code: j.code, title: j.title, department: j.department, location: j.location, experience: j.experience, ctcFrom: j.ctcFrom, ctcTo: j.ctcTo, description: j.description, openings: j.openings, status: j.status, openToAll: j.openToAll,
    referralShareBp: j.referralShareBp ?? j.client.agreements[0]?.referralShareBp ?? null, hasAgreement: j.client.agreements.length > 0, client: { id: j.client.id, name: j.client.name }, sharedWith: j.shares.map((s) => partnerRef(s.partner)), referrals: j._count.submissions, createdAt: j.createdAt,
  })));
});
const jobBody = z.object({
  clientId: id, title: text('the job title'), department: optText(80), location: optText(80), experience: optText(60), ctcFrom: money('the lowest yearly CTC'), ctcTo: money('the highest yearly CTC'), description: optText(4000),
  openings: count('the openings', 1, 500).default(1), openToAll: bool.default(false),
});
staffRouter.post('/jobs', HIRING, async (req, res) => {
  const d = parse(jobBody, req.body);
  if (d.ctcTo < d.ctcFrom) throw bad('The highest CTC is below the lowest.', 'ctcTo');
  const row = await change(async (tx) => {
    if (!await tx.client.findUnique({ where: { id: d.clientId } })) throw notFound('Client not found.');
    const j = await tx.requirement.create({ data: { ...d, code: await nextCode(tx, 'job', 'JOB', 4), createdById: req.user.id } });
    await audit(tx, req.ctx, 'Job added', 'Requirement', j.id, `${j.code}: ${j.title}`);
    return j;
  });
  res.status(201).json({ id: row.id, code: row.code });
});
staffRouter.put('/jobs/:id/sharing', HIRING, async (req, res) => {
  const d = parse(z.object({ partnerIds: z.array(id).max(500), openToAll: z.boolean(), status: z.enum(['OPEN', 'CLOSED']) }), req.body);
  await change(async (tx) => {
    const j = await tx.requirement.findUnique({ where: { id: req.params.id } });
    if (!j) throw notFound();
    const partners = await tx.partner.findMany({ where: { id: { in: d.partnerIds }, status: 'ACTIVE', role: { in: ['FR', 'CR', 'CORP'] } } });
    await tx.jobShare.deleteMany({ where: { requirementId: j.id, NOT: { partnerId: { in: partners.map((p) => p.id) } } } });
    await tx.jobShare.createMany({ data: partners.map((p) => ({ requirementId: j.id, partnerId: p.id })), skipDuplicates: true });
    await tx.requirement.update({ where: { id: j.id }, data: { openToAll: d.openToAll, status: d.status } });
    await audit(tx, req.ctx, 'Job sharing changed', 'Requirement', j.id, `${j.code}: ${d.status}, ${partners.map((p) => p.code).join(', ') || 'no partners'}${d.openToAll ? ', open to all referrers' : ''}`);
  });
  ok(res);
});
// The amount is worked out by the system. A different share for one job needs a reason and a second Super Admin (R-38, R-44).
staffRouter.post('/jobs/:id/share', FOUNDER, async (req, res) => {
  const d = parse(z.object({ percent: percent("the referrer's share", 0), reason: note('why') }), req.body);
  await change(async (tx) => {
    const j = await tx.requirement.findUnique({ where: { id: req.params.id } });
    if (!j) throw notFound();
    const a = await checkJobShare(tx, j, d.percent);
    await proposeRate(tx, req.ctx, { key: 'JOB_SHARE', subjectId: j.id, label: `Referrer share for ${j.code} ${j.title}`, oldBp: j.referralShareBp ?? a.referralShareBp, newBp: d.percent, reason: d.reason });
  });
  ok(res);
});

// ---- referrals waiting for the candidate --------------------------------------------------------
staffRouter.get('/submissions', HIRING, async (req, res) => {
  await change((tx) => expireSubmissions(tx));
  const rows = await db.submission.findMany({ where: { outcome: { not: 'ACCEPTED' } }, include: { partner: true, requirement: { include: { client: true } }, consents: { orderBy: { createdAt: 'desc' } } }, orderBy: { createdAt: 'desc' }, take: 500 });
  res.json(rows.map((s) => ({
    id: s.id, code: s.code, outcome: s.outcome, reason: s.internalReason, createdAt: s.createdAt, name: s.name, dob: s.dob, phone: s.phone, email: s.email, city: s.city, experience: s.experience, councilNo: s.councilNo, note: s.note, resumeId: s.resumeId,
    job: { code: s.requirement.code, title: s.requirement.title, client: s.requirement.client.name }, partner: partnerRef(s.partner), linkUntil: s.consents[0]?.status === 'PENDING' ? s.consents[0].expiresAt : null,
  })));
});
staffRouter.post('/submissions/:id/review', HIRING, async (req, res) => {
  const d = parse(z.object({ samePerson: z.boolean(), note: note('how you know') }), req.body);
  await change((tx) => reviewSubmission(tx, req.ctx, req.params.id, d));
  if (!d.samePerson) await autoConsentLink(req.ctx, req.params.id);
  ok(res);
});
staffRouter.post('/submissions/:id/consent-link', HIRING, async (req, res) => res.json(await consentLinkFor(req.ctx, req.params.id)));

// ---- applications ------------------------------------------------------------------------------
const MISSED = (a) => a.stage === 'LEFT' && a.leftOn < a.guaranteeEnd && !a.replacedBy;
staffRouter.get('/applications', async (req, res) => {
  const rows = await db.application.findMany({
    include: { candidate: true, partner: true, submission: true, invoice: { include: { credits: true } }, replacedBy: true, requirement: { include: { client: true } } }, orderBy: { updatedAt: 'desc' }, take: 1000,
  });
  const claims = await db.ownershipClaim.findMany({ where: { subjectType: 'CANDIDATE', subjectId: { in: rows.map((r) => r.candidateId) }, status: { in: ['PENDING', 'ACTIVE'] } }, include: { calls: { where: openCall() } } });
  const claimOf = new Map(claims.map((c) => [c.subjectId, c]));
  const who = await names(claims.map((c) => c.calls[0]?.recruiterId));
  const contacts = req.user.role !== 'FINANCE'; // not needed to invoice or pay
  res.json(rows.map((a) => {
    const claim = a.forwarded ? null : claimOf.get(a.candidateId);
    return {
      id: a.id, code: a.code, stage: a.stage, next: NEXT[a.stage], frozen: a.frozen ? a.frozenReason : null, createdAt: a.createdAt, joiningDate: a.joiningDate, leftOn: a.leftOn, replacementDays: a.replacementDays, tier: a.tier,
      guaranteeEnd: a.guaranteeEnd, guaranteeConfirmed: !!a.guaranteeConfirmedAt, canConfirm: (a.stage === 'JOINED' || (a.stage === 'LEFT' && a.leftOn >= a.guaranteeEnd)) && !a.guaranteeConfirmedAt && a.guaranteeEnd <= today(),
      candidate: { id: a.candidate.id, isTest: a.candidate.isTest, code: a.candidate.code, name: a.candidate.name, dob: contacts ? a.candidate.dob : null, phone: contacts ? a.candidate.phone : null, email: contacts ? a.candidate.email : null, city: a.candidate.city, experience: a.candidate.experience, councilNo: a.candidate.councilNo },
      job: { code: a.requirement.code, title: a.requirement.title, client: a.requirement.client.name }, partner: partnerRef(a.partner), resumeId: a.resumeId, joiningProofId: a.joiningProofId, invoice: a.invoice?.number ?? null,
      claim: claim ? { id: claim.id, status: claim.status, until: claim.endsAt, callBy: claim.calls[0]?.dueAt ?? null, caller: who(claim.calls[0]?.recruiterId), mine: claim.calls[0]?.recruiterId === req.user.id } : null,
      replaceable: a.stage === 'SELECTED' ? rows.filter((r) => r.requirementId === a.requirementId && MISSED(r) && !r.invoice?.credits.length).map((r) => ({ id: r.id, name: r.candidate.name, code: r.code })) : [],
    };
  }));
});
staffRouter.get('/applications/:id/history', async (req, res) => {
  const rows = await db.stageEvent.findMany({ where: { applicationId: req.params.id }, orderBy: { createdAt: 'asc' } });
  const who = await names(rows.map((r) => r.actorId));
  res.json(rows.map((r) => ({ from: r.from, to: r.to, note: r.note, by: who(r.actorId) ?? 'Partner or referral page', at: r.createdAt })));
});
staffRouter.post('/claims/:id/call', HIRING, async (req, res) => {
  const d = parse(z.object({ result: z.enum(['CONFIRMED', 'KNOWN', 'UNKNOWN'], { error: 'Choose what the candidate said.' }), note: note('what the candidate said, and whether anyone asked for money', 5), reason: optText() }), req.body);
  await change((tx) => recordCall(tx, req.ctx, req.params.id, d));
  ok(res);
});
staffRouter.post('/applications/:id/stage', HIRING, async (req, res) => {
  const d = parse(z.object({ to: z.enum(['SCREENING', 'INTERVIEW', 'SELECTED', 'REJECTED']), note: optText() }), req.body);
  await change((tx) => moveStage(tx, req.ctx, req.params.id, d.to, d));
  ok(res);
});
staffRouter.post('/applications/:id/join', HIRING, upload.single('file'), async (req, res) => {
  const blank = (v) => (v === '' ? undefined : v);
  const d = parse(z.object({ joiningDate: day('the joining date'), offeredCtc: money('the yearly CTC'), replacementFor: z.preprocess(blank, id.optional()) }), req.body);
  if (d.joiningDate > today()) throw bad('Record the joining on or after the day itself.', 'joiningDate');
  const proof = await storeFile(req.file, PROOF, req.user.id, req.ctx);
  try {
    await change((tx) => recordJoining(tx, req.ctx, req.params.id, d, proof));
  } catch (err) {
    await discardFile(proof);
    throw err;
  }
  ok(res);
});
staffRouter.post('/applications/:id/guarantee', HIRING, async (req, res) => {
  const d = parse(z.object({ note: note('who at the client confirmed, and how', 5) }), req.body);
  await change((tx) => confirmGuarantee(tx, req.ctx, req.params.id, d));
  ok(res);
});
staffRouter.post('/applications/:id/leave', HIRING, async (req, res) => {
  const d = parse(z.object({ leftOn: day('the last working day'), note: note('why they left') }), req.body);
  await change((tx) => recordLeaving(tx, req.ctx, req.params.id, d));
  ok(res);
});
// Phones, emails and last contact dates from TeamLink's own system (R-16). Only these three are kept.
staffRouter.post('/internal-contacts', HIRING, async (req, res) => {
  const d = parse(z.object({ rows: text('the list', 2_000_000) }), req.body);
  const rows = d.rows.split(/\r?\n/).map((line) => line.split(',').map((x) => x.trim().replace(/^"|"$/g, ''))).filter((r) => r.some(Boolean));
  const good = rows.map(([p, e, on]) => ({ phoneKey: phoneKey(p), emailKey: emailKey(e), lastContactOn: parseDay(on) })).filter((r) => (r.phoneKey || r.emailKey) && r.lastContactOn);
  if (!good.length) throw bad('No usable line. Each line needs: phone, email, last contact date (2026-12-31).', 'rows');
  await change(async (tx) => {
    for (const r of good) {
      const known = await tx.internalContact.findMany({ where: { OR: [r.phoneKey && { phoneKey: r.phoneKey }, r.emailKey && { emailKey: r.emailKey }].filter(Boolean) } });
      for (const k of known) await tx.internalContact.update({ where: { id: k.id }, data: { lastContactOn: later(k.lastContactOn, r.lastContactOn) } });
      const seen = (key) => known.some((k) => k[key] === r[key]);
      const fresh = { phoneKey: seen('phoneKey') ? null : r.phoneKey, emailKey: seen('emailKey') ? null : r.emailKey };
      if (fresh.phoneKey || fresh.emailKey) await tx.internalContact.create({ data: { ...fresh, lastContactOn: r.lastContactOn } });
    }
    await audit(tx, req.ctx, "TeamLink's own contacts imported", 'InternalContact', null, `${good.length} lines`);
  });
  res.json({ added: good.length, skipped: rows.length - good.length });
});

// Every file opened is recorded, and each role opens only the kinds it works with.
staffRouter.get('/files/:id', async (req, res) => {
  const f = await db.storedFile.findUnique({ where: { id: req.params.id } });
  if (!f) throw notFound();
  const kinds = [
    ['Resume', 'Application', () => db.application.findFirst({ where: { resumeId: f.id } }), ['SUPER_ADMIN', 'RECRUITER', 'FRAUD_REVIEWER']],
    ['Resume', 'Submission', () => db.submission.findFirst({ where: { resumeId: f.id } }), ['SUPER_ADMIN', 'RECRUITER', 'FRAUD_REVIEWER']],
    ['Joining proof', 'Application', () => db.application.findFirst({ where: { joiningProofId: f.id } }), ['SUPER_ADMIN', 'RECRUITER', 'FINANCE', 'FRAUD_REVIEWER']],
    ['Partner photo', 'Partner', () => db.partner.findFirst({ where: { photoId: f.id } }), ['SUPER_ADMIN', 'FINANCE', 'FRAUD_REVIEWER']],
    ['Client agreement', 'ClientAgreement', () => db.clientAgreement.findFirst({ where: { fileId: f.id } }), ['SUPER_ADMIN', 'RECRUITER', 'FINANCE']],
  ];
  for (const [kind, entity, find, roles] of kinds) {
    const row = await find();
    if (!row) continue;
    if (!roles.includes(req.user.role)) throw forbidden();
    await change((tx) => audit(tx, req.ctx, `${kind} opened`, entity, row.id, row.code ?? `v${row.version}`));
    return sendFile(res, f);
  }
  throw notFound();
});

// ---- disputes and fraud ---------------------------------------------------------------------------
staffRouter.get('/disputes', async (req, res) => {
  const rows = await db.dispute.findMany({ include: { partner: true, claim: { include: { partner: true } } }, orderBy: { createdAt: 'desc' } });
  const subs = await db.submission.findMany({ where: { id: { in: rows.map((r) => r.submissionId).filter(Boolean) } } });
  const leads = await db.clientLead.findMany({ where: { id: { in: rows.map((r) => r.leadId).filter(Boolean) } } });
  const about = (d) => {
    const s = subs.find((x) => x.id === d.submissionId);
    const l = leads.find((x) => x.id === d.leadId);
    return s ? { type: 'Candidate', name: s.name, code: s.code, found: s.internalReason } : l ? { type: 'Client', name: l.companyName, code: l.code, found: l.reviewNote } : null;
  };
  res.json(rows.map((d) => ({
    id: d.id, code: d.code, status: d.status, reason: d.reason, resolution: d.resolution, appeal: d.appeal, createdAt: d.createdAt, answerBy: answerBy(d), late: answerBy(d) < today() && !!answerBy(d), raisedBy: partnerRef(d.partner), owner: d.claim ? partnerRef(d.claim.partner) : null, about: about(d),
    canUphold: !!d.claim && ['PENDING', 'ACTIVE'].includes(d.claim.status), canDecide: d.status === 'OPEN' || (d.status === 'APPEALED' && req.user.role === 'SUPER_ADMIN' && d.firstDecidedById !== req.user.id),
  })));
});
staffRouter.post('/disputes/:id/resolve', FRAUD, async (req, res) => {
  const d = parse(z.object({ uphold: z.boolean(), resolution: note('the reason for your decision', 5) }), req.body);
  await change((tx) => resolveDispute(tx, req.ctx, req.params.id, d));
  ok(res);
});

staffRouter.get('/fraud', FRAUD, async (req, res) => {
  const [cases, loose] = await Promise.all([
    db.fraudCase.findMany({ include: { partner: { include: { notices: { orderBy: { createdAt: 'desc' } } } }, signals: { orderBy: { createdAt: 'asc' } } }, orderBy: { createdAt: 'desc' } }),
    db.fraudSignal.findMany({ where: { caseId: null }, include: { partner: true }, orderBy: { createdAt: 'desc' }, take: 200 }),
  ]);
  const who = await names(cases.map((c) => c.decidedById));
  res.json({
    cases: cases.map((c) => ({
      id: c.id, code: c.code, status: c.status, decision: c.decision, decidedBy: who(c.decidedById), decidedAt: c.decidedAt, createdAt: c.createdAt, partner: { ...partnerRef(c.partner), status: c.partner.status }, signals: c.signals.map(signalView),
      holdsAll: !c.signals.length || c.signals.some((s) => !s.submissionId),
      breach: BREACHES[c.breach]?.[0] ?? null, step: c.step, appeal: c.appeal, appealAnswer: c.appealAnswer, appealDue: c.appealedAt && !c.appealDecidedAt ? appealDue(c.appealedAt) : null, canDecideAppeal: req.user.role === 'SUPER_ADMIN' && c.decidedById !== req.user.id,
      score: c.signals.reduce((n, s) => n + s.points, 0), notices: c.partner.notices.filter((n) => n.createdAt >= c.createdAt).map((n) => ({ text: n.text, reply: n.reply, replyBy: n.replyBy })),
    })),
    signals: loose.map((s) => ({ ...signalView(s), partner: partnerRef(s.partner) })),
  });
});
staffRouter.post('/fraud/:id/decide', FRAUD, async (req, res) => {
  const d = parse(z.object({ confirmed: z.boolean(), decision: note('what you checked and why', 10), breach: z.enum(Object.keys(BREACHES), { error: 'Choose the rule that was broken.' }).optional(), forfeit: z.array(id).max(500).default([]) }), req.body);
  const step = await change((tx) => decideCase(tx, req.ctx, req.params.id, d));
  ok(res, { step });
});

// ---- invoices and the monthly payment run -------------------------------------------------------------
staffRouter.get('/finance', MONEY, async (req, res) => {
  const [toInvoice, invoices, entries, runs] = await Promise.all([
    db.application.findMany({ where: { stage: 'JOINED', invoice: null, replacementForId: null }, include: { candidate: true, requirement: { include: { client: true } } }, orderBy: { joiningDate: 'asc' } }),
    db.clientInvoice.findMany({ include: { client: true, payments: { orderBy: { receivedOn: 'asc' } }, credits: { orderBy: { createdAt: 'asc' } }, followUps: { include: { partner: true }, orderBy: { doneOn: 'desc' } }, application: { include: { candidate: true, requirement: true } } }, orderBy: { createdAt: 'desc' } }),
    describeEntries(db),
    db.payoutRun.findMany({ include: { payouts: { orderBy: { number: 'asc' }, include: { partner: true, bankAccount: true, lines: { include: { entry: { include: { application: { include: { candidate: true } } } } } } } } }, orderBy: { createdAt: 'desc' } }),
  ]);
  const who = await names([...runs.flatMap((r) => [r.preparedById, r.approvedById, ...r.payouts.map((p) => p.paidById)]), ...invoices.flatMap((i) => i.payments.map((p) => p.recordedById))]);
  const partners = [...new Map(entries.map((e) => [e.partnerId, e.partner])).values()];
  const risks = new Map(await Promise.all(partners.map(async (p) => [p.id, (await riskOf(db, p.id)).level])));
  const balances = await Promise.all(partners.map(async (p) => {
    const sum = (...st) => entries.filter((e) => e.partnerId === p.id && st.includes(e.state)).reduce((n, e) => n + e.amount, 0);
    return { partner: partnerRef(p), waiting: sum('WAITING'), ready: sum('READY', 'DEDUCT'), inPayout: sum('IN_PAYOUT'), paid: sum('PAID'), risk: risks.get(p.id), blocks: (await partnerBlocks(db, p)).reasons };
  }));
  const me = req.user.id;
  res.json({
    payoutDay: policy.payoutDay, cutoffDay: policy.cutoffDay,
    toInvoice: toInvoice.map((a) => ({ id: a.id, code: a.code, candidate: a.candidate.name, job: a.requirement.title, client: a.requirement.client.name, joiningDate: a.joiningDate, offeredCtc: a.offeredCtc, feeBp: a.feeBp, joiningProofId: a.joiningProofId })),
    invoices: invoices.map((i) => ({
      id: i.id, number: i.number, client: i.client.name, candidate: i.application.candidate.name, job: i.application.requirement.title, fee: i.fee, gst: i.gst, total: i.total, invoiceDate: i.invoiceDate, dueOn: i.dueOn, ...invoiceView(i),
      payments: i.payments.map((p) => ({ id: p.id, amount: p.amount, tds: p.tds, receivedOn: p.receivedOn, reference: p.reference, matched: !!p.matchedAt, recordedBy: who(p.recordedById), mine: p.recordedById === me })),
      credits: i.credits.map((c) => ({ id: c.id, number: c.number, amount: c.amount, kind: c.kind, reason: c.reason, approved: !!c.approvedAt, mine: c.createdById === me })),
      followUps: i.followUps.map((f) => ({ partner: f.partner.name, how: f.how, outcome: f.outcome, doneOn: f.doneOn })),
    })),
    entries: entries.map((e) => ({
      id: e.id, type: e.type, kind: e.kind, partner: partnerRef(e.partner), applicationId: e.applicationId, application: e.application.code, candidate: e.application.candidate.name, rateBp: e.rateBp, netFee: e.netFee, amount: e.amount, holdUntil: e.holdUntil, state: e.state, reasons: e.reasons,
      canHoldBack: req.user.role === 'SUPER_ADMIN' && e.type === 'EARNED' && ['READY', 'WAITING'].includes(e.state) && risks.get(e.partnerId) !== 'GREEN',
    })),
    balances,
    runs: runs.map((r) => ({
      id: r.id, number: r.number, sentAt: r.sentAt, runOn: r.runOn, cutoff: r.cutoff, status: r.status, createdAt: r.createdAt, fileHash: r.fileHash, preparedBy: who(r.preparedById), approvedBy: who(r.approvedById), iPrepared: r.preparedById === me, iApproved: r.approvedById === me,
      payouts: r.payouts.map((p) => ({
        id: p.id, number: p.number, partner: partnerRef(p.partner), bank: { id: p.bankAccountId, last4: p.bankAccount.last4 }, gross: p.gross, gst: p.gst, tds: p.tds, net: p.net, status: p.status, paidOn: p.paidOn, paidBy: who(p.paidById), reference: p.reference, cancelReason: p.cancelReason, risk: risks.get(p.partnerId),
        lines: p.lines.map((l) => ({ application: l.entry.application.code, candidate: l.entry.application.candidate.name, amount: l.amount })),
      })),
    })),
  });
});
staffRouter.post('/applications/:id/invoice', MONEY, async (req, res) => {
  const d = parse(z.object({ invoiceDate: day('the invoice date') }), req.body);
  const inv = await change((tx) => raiseInvoice(tx, req.ctx, req.params.id, d));
  res.status(201).json({ id: inv.id, number: inv.number });
});
staffRouter.post('/invoices/:id/payments', MONEY, async (req, res) => {
  const d = parse(z.object({ received: money('the amount received in the bank'), tds: optMoney('the TDS the client kept'), receivedOn: day('the date received'), reference: text('the bank reference (UTR)', 60, 4) }), req.body);
  const p = await change((tx) => recordPayment(tx, req.ctx, req.params.id, { ...d, tds: d.tds ?? 0 }));
  res.status(201).json({ id: p.id });
});
staffRouter.post('/payments/:id/match', FOUNDER, async (req, res) => { await change((tx) => matchPayment(tx, req.ctx, req.params.id)); ok(res); });
staffRouter.post('/invoices/:id/credits', MONEY, async (req, res) => {
  const d = parse(z.object({ kind: z.enum(Object.keys(CREDIT_KINDS)).default('CREDIT_NOTE'), amount: money('the amount with GST'), reason: note('why') }), req.body);
  const c = await change((tx) => requestCredit(tx, req.ctx, req.params.id, d));
  res.status(201).json({ id: c.id, number: c.number });
});
staffRouter.post('/credits/:id/approve', FOUNDER, async (req, res) => { await change((tx) => approveCredit(tx, req.ctx, req.params.id)); ok(res); });
staffRouter.post('/applications/:id/hold-back', FOUNDER, async (req, res) => {
  const d = parse(z.object({ partnerId: id, reason: note('why', 5) }), req.body);
  await change((tx) => holdBack(tx, req.ctx, req.params.id, d.partnerId, d.reason));
  ok(res);
});
staffRouter.post('/runs', MONEY, async (req, res) => {
  const { run, skipped } = await change((tx) => prepareRun(tx, req.ctx));
  res.status(201).json({ id: run.id, number: run.number, skipped });
});
staffRouter.post('/runs/:id/approve', FOUNDER, async (req, res) => {
  const unchecked = await change(async (tx) => {
    await approveRun(tx, req.ctx, req.params.id);
    return noteUnfinished(tx, req.ctx, req.params.id);
  });
  ok(res, { unchecked });
});
staffRouter.get('/runs/:id/file', MONEY, async (req, res) => {
  const { run, file } = await change((tx) => runFile(tx, req.ctx, req.params.id));
  res.attachment(`${run.number}.csv`).set({ 'Cache-Control': 'private, no-store', 'X-File-SHA256': run.fileHash }).type('text/csv; charset=utf-8').send(file);
});
staffRouter.post('/payouts/:id/pay', MONEY, async (req, res) => {
  const d = parse(z.object({ paidOn: day('the payment date'), reference: text('the bank reference (UTR)', 60, 4) }), req.body);
  await change((tx) => payPayout(tx, req.ctx, req.params.id, d));
  ok(res);
});
staffRouter.post('/payouts/:id/remove', MONEY, async (req, res) => {
  const d = parse(z.object({ reason: note('why') }), req.body);
  await change((tx) => removePayout(tx, req.ctx, req.params.id, d.reason));
  ok(res);
});

// ---- reports -------------------------------------------------------------------------------------------------
const REPORTS = {
  partners: async () => {
    const [partners, entries] = await Promise.all([
      db.partner.findMany({ where: { NOT: { code: TEAMLINK } }, include: { submissions: true, applications: true, leads: true, cases: true }, orderBy: { code: 'asc' } }), describeEntries(db),
    ]);
    return Promise.all(partners.map(async (p) => {
      const sum = (f) => entries.filter((e) => e.partnerId === p.id && f(e)).reduce((n, e) => n + e.amount, 0);
      return {
        Code: p.code, Name: p.name, Role: p.role, Status: p.status, Trust: (await trustOf(db, p)).level, 'Risk score': (await riskOf(db, p.id)).score, Referrals: p.submissions.length, 'Agreed by candidate': p.submissions.filter((s) => s.outcome === 'ACCEPTED').length, 'Client leads': p.leads.length,
        Joined: p.applications.filter((a) => a.joiningDate).length, 'Left early': p.applications.filter((a) => a.leftOn && a.leftOn < a.guaranteeEnd).length, 'Commission (₹)': sum((e) => e.state !== 'CANCELLED') / 100, 'Paid (₹)': sum((e) => e.state === 'PAID') / 100, 'Fraud cases': p.cases.length,
      };
    }));
  },
  'client-dues': async () => {
    const rows = await db.clientInvoice.findMany({ include: { client: true, payments: true, credits: true, followUps: true }, orderBy: { dueOn: 'asc' } });
    return rows.map((i) => ({ i, ...invoiceView(i) })).filter((x) => x.due > 0).map(({ i, paid, credited, due }) => {
      const late = Math.max(0, Math.round((today() - i.dueOn) / 86_400_000));
      return { Invoice: i.number, Client: i.client.name, Date: ymd(i.invoiceDate), 'Due on': ymd(i.dueOn), 'Total (₹)': i.total / 100, 'Received (₹)': paid / 100, 'Credited (₹)': credited / 100, 'Due (₹)': due / 100, 'Days late': late, Ageing: !late ? 'Not due' : late <= 30 ? '1 to 30' : late <= 60 ? '31 to 60' : late <= 90 ? '61 to 90' : 'Over 90', 'Follow-ups': i.followUps.length };
    });
  },
  payouts: async () => {
    const rows = await db.payout.findMany({ include: { partner: true, run: true }, orderBy: { createdAt: 'desc' } });
    const who = await names(rows.flatMap((p) => [p.run.preparedById, p.run.approvedById, p.paidById]));
    return rows.map((p) => ({
      Payout: p.number, Run: p.run.number, Partner: `${p.partner.code} ${p.partner.name}`, Status: p.status, 'Commission (₹)': p.gross / 100, 'GST (₹)': p.gst / 100, 'TDS (₹)': p.tds / 100, 'Net (₹)': p.net / 100,
      Prepared: who(p.run.preparedById), Approved: who(p.run.approvedById), Paid: who(p.paidById), 'Paid on': p.paidOn ? ymd(p.paidOn) : null, Reference: p.reference,
    }));
  },
  joinings: async () => {
    const rows = await db.application.findMany({ where: { NOT: { joiningDate: null } }, include: { candidate: true, partner: true, requirement: { include: { client: true } }, entries: true, invoice: true }, orderBy: { joiningDate: 'desc' } });
    return rows.map((a) => {
      const commission = a.entries.reduce((n, e) => n + e.amount, 0);
      return {
        Application: a.code, Candidate: a.candidate.name, Job: a.requirement.title, Client: a.requirement.client.name, Partner: `${a.partner.code} ${a.partner.name}`, Joined: ymd(a.joiningDate), 'Replacement until': ymd(a.guaranteeEnd), 'Client confirmed': a.guaranteeConfirmedAt ? 'Yes' : 'No', Left: a.leftOn ? ymd(a.leftOn) : null,
        'Fee (₹)': a.invoice ? a.invoice.fee / 100 : null, 'Commission (₹)': commission / 100, 'Commission, % of fee': a.invoice ? Math.round((commission * 1000) / a.invoice.fee) / 10 : null,
      };
    });
  },
};
staffRouter.get('/reports/:name', MONEY, async (req, res) => {
  if (!Object.hasOwn(REPORTS, req.params.name)) throw notFound();
  const rows = await REPORTS[req.params.name]();
  const csv = req.query.format === 'csv';
  await change((tx) => audit(tx, req.ctx, csv ? 'Report downloaded' : 'Report opened', 'Report', req.params.name, `${rows.length} rows`));
  if (!csv) return res.json(rows);
  res.attachment(`${req.params.name}-${ymd(today())}.csv`);
  return res.type('text/csv; charset=utf-8').send(toCsv(rows));
});

// ---- audit log and staff -------------------------------------------------------------------------------------
staffRouter.get('/audit', FRAUD, async (req, res) => {
  const before = Math.min(Math.max(Math.trunc(Number(req.query.before)), 0), 2_147_483_647) || undefined;
  const q = String(req.query.q || '').trim();
  const like = { contains: q, mode: 'insensitive' };
  res.json(await db.auditLog.findMany({
    where: { ...(before ? { seq: { lt: before } } : {}), ...(q ? { OR: [{ action: like }, { actorName: like }, { detail: like }] } : {}) },
    orderBy: { seq: 'desc' }, take: 100, select: { seq: true, at: true, actorName: true, action: true, entity: true, detail: true, ip: true },
  }));
});
staffRouter.post('/audit/verify', FRAUD, async (req, res) => res.json(await verifyChain(db)));

staffRouter.get('/users', FOUNDER, async (req, res) => {
  const rows = await db.user.findMany({ where: { partnerId: null }, include: { relatives: true }, orderBy: { createdAt: 'asc' } });
  res.json(rows.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, twoStep: !!u.mfaEnabledAt, lastLoginAt: u.lastLoginAt, bankOnFile: !!u.bankHash, relatives: u.relatives.map((r) => ({ name: r.name, relation: r.relation })) })));
});

// Partners who were here before the employee's details were entered.
export async function flagPartners(tx, ctx, keys, who) {
  const or = [keys.phoneKey && { phoneKey: keys.phoneKey }, keys.emailKey && { emailKey: keys.emailKey }, keys.panHash && { panHash: keys.panHash }].filter(Boolean);
  for (const p of await tx.partner.findMany({ where: { OR: or } })) await signal(tx, ctx, { code: 'STAFF_CONTACT', partnerId: p.id, key: who, evidence: `${p.code} has the phone, email or PAN of ${who}` });
  if (!keys.bankHash) return;
  for (const b of await tx.partnerBankAccount.findMany({ where: { accountHash: keys.bankHash }, include: { partner: true } })) await signal(tx, ctx, { code: 'STAFF_ACCOUNT', partnerId: b.partnerId, key: b.accountHash.slice(0, 16), evidence: `${b.partner.code} uses the account ending ${b.last4} of ${who}` });
}
// Giving someone a login is confirmed with the Super Admin's own password, so an unlocked screen is not enough.
const ownPassword = z.string({ error: 'Enter your own password.' }).max(200);
const temporary = () => ({ mustChangePassword: true, tempPasswordUntil: addDays(new Date(), policy.tempPasswordDays) });
staffRouter.post('/users', FOUNDER, async (req, res) => {
  const d = parse(z.object({ name: text('the name'), email, phone, role: z.enum(['SUPER_ADMIN', 'RECRUITER', 'FINANCE', 'FRAUD_REVIEWER'], { error: 'Choose a role.' }), salaryAccount: z.preprocess((v) => String(v ?? '').replace(/\s/g, '') || undefined, z.string().regex(/^\d{9,18}$/, 'Enter a correct account number.').optional()), pan: optPan, password: ownPassword }), req.body);
  await confirmPassword(req, d.password);
  const temp = tempPassword();
  const passwordHash = await hashPassword(temp);
  await change(async (tx) => {
    if (await tx.user.findUnique({ where: { email: d.email } })) throw conflict('A login with this email already exists.', { field: 'email' });
    const u = await tx.user.create({ data: { name: d.name, email: d.email, phoneKey: phoneKey(d.phone), role: d.role, passwordHash, ...temporary(), bankHash: d.salaryAccount ? lookupHash('bank', d.salaryAccount) : null, panHash: d.pan ? lookupHash('pan', d.pan) : null } });
    await audit(tx, req.ctx, 'Staff login created', 'User', u.id, `${u.email}: ${u.role}`);
    await flagPartners(tx, req.ctx, { phoneKey: u.phoneKey, emailKey: emailKey(u.email), bankHash: u.bankHash, panHash: u.panHash }, `employee ${u.name}`);
  });
  res.status(201).json({ temporaryPassword: temp });
});
staffRouter.post('/users/:id/relatives', FOUNDER, async (req, res) => {
  const d = parse(z.object({ name: text('the name'), relation: text('how they are related', 40), phone }), req.body);
  await change(async (tx) => {
    const u = await tx.user.findFirst({ where: { id: req.params.id, partnerId: null } });
    if (!u) throw notFound();
    const r = await tx.staffRelative.create({ data: { userId: u.id, name: d.name, relation: d.relation, phoneKey: phoneKey(d.phone) } });
    await audit(tx, req.ctx, 'Relative declared', 'User', u.id, `${u.name}: ${d.relation}`);
    await flagPartners(tx, req.ctx, { phoneKey: r.phoneKey }, `${d.relation} of employee ${u.name}`);
  });
  res.status(201).json({ ok: true });
});
staffRouter.post('/users/:id/reset', FOUNDER, async (req, res) => {
  const d = parse(z.object({ password: ownPassword, reason: note('why') }), req.body);
  await confirmPassword(req, d.password);
  const temp = tempPassword();
  const passwordHash = await hashPassword(temp);
  await change(async (tx) => {
    const u = await tx.user.findUnique({ where: { id: req.params.id } });
    if (!u) throw notFound();
    if (u.id === req.user.id) throw conflict('Change your own password from your account page.');
    await tx.user.update({ where: { id: u.id }, data: { passwordHash, ...temporary(), failedLogins: 0, lockedUntil: null, mfaEnabledAt: null, mfaSecretEnc: null, mfaLastStep: null } });
    await endSessions(tx, u.id);
    await audit(tx, req.ctx, 'Password and two-step sign-in reset', 'User', u.id, `${u.email}: ${d.reason}`);
  });
  res.json({ temporaryPassword: temp });
});
staffRouter.post('/users/:id/status', FOUNDER, async (req, res) => {
  const d = parse(z.object({ status: z.enum(['ACTIVE', 'DISABLED']) }), req.body);
  await change(async (tx) => {
    const u = await tx.user.findFirst({ where: { id: req.params.id, partnerId: null } });
    if (!u) throw notFound();
    if (u.id === req.user.id) throw conflict('You cannot switch off your own login.');
    await tx.user.update({ where: { id: u.id }, data: { status: d.status, disabledAt: d.status === 'DISABLED' ? new Date() : null } });
    if (d.status === 'DISABLED') await endSessions(tx, u.id);
    await assignCalls(tx);
    await audit(tx, req.ctx, `Staff login ${d.status.toLowerCase()}`, 'User', u.id, u.email);
  });
  ok(res);
});
