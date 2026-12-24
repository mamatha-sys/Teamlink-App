import { Router } from 'express';
import { policy } from '../config.js';
import { change, db, nextCode } from '../db.js';
import { audit, verifyChain } from '../lib/audit.js';
import { decrypt, lookupHash, tempPassword } from '../lib/crypto.js';
import { toCsv } from '../lib/csv.js';
import { addDays, today, ymd } from '../lib/dates.js';
import { bad, conflict, forbidden, notFound } from '../lib/errors.js';
import { discardFile, PROOF, sendFile, storeFile, upload } from '../lib/files.js';
import { companyKey, domainKey, emailKey, phoneKey } from '../lib/normalize.js';
import { bool, day, email, id, money, optEmail, optGstin, optText, parse, phone, text, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { checkBankAccount, checkPartnerContact, SIGNALS } from '../services/fraud.js';
import {
  approvePayout, cancelPayout, describeEntries, invoiceView, partnerBlocks, payPayout, preparePayout, raiseInvoice, recordLeaving, recordPayment,
} from '../services/money.js';
import { acceptLead, clientMatches, decideClaim, moveStage, newConsentLink, NEXT, recordJoining, resolveDispute } from '../services/referrals.js';
import { endSessions } from '../services/sessions.js';
import { hashPassword } from './auth.js';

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
const partnerRef = (p) => ({ id: p.id, code: p.code, name: p.name, role: p.role });

// ---- founder dashboard -------------------------------------------------------------
staffRouter.get('/dashboard', async (req, res) => {
  const monthStart = new Date(`${ymd(today()).slice(0, 7)}-01T00:00:00Z`);
  const seesMoney = ['SUPER_ADMIN', 'FINANCE'].includes(req.user.role);
  const [stages, partners, leads, claims, disputes, cases, banks, payouts, joinings, signals] = await Promise.all([
    db.application.groupBy({ by: ['stage'], _count: true }),
    db.partner.groupBy({ by: ['role', 'status'], _count: true }),
    db.clientLead.count({ where: { status: 'SUBMITTED' } }),
    db.ownershipClaim.count({ where: { status: 'PENDING' } }),
    db.dispute.count({ where: { status: 'OPEN' } }),
    db.fraudCase.count({ where: { status: 'OPEN' } }),
    db.partnerBankAccount.count({ where: { status: 'PENDING' } }),
    db.payout.groupBy({ by: ['status'], _count: true, _sum: { net: true } }),
    db.application.count({ where: { joiningDate: { gte: monthStart } } }),
    db.fraudSignal.findMany({ orderBy: { createdAt: 'desc' }, take: 6, include: { partner: true } }),
  ]);
  const by = (status) => payouts.find((p) => p.status === status);
  const out = {
    stages: Object.fromEntries(stages.map((s) => [s.stage, s._count])),
    partners: partners.map((p) => ({ role: p.role, status: p.status, count: p._count })),
    joiningsThisMonth: joinings,
    queues: {
      partners: partners.filter((p) => p.status === 'PENDING').reduce((n, p) => n + p._count, 0), leads, claims, disputes, cases, banks,
      toApprove: by('PREPARED')?._count ?? 0, toPay: by('APPROVED')?._count ?? 0,
    },
    signals: signals.map((s) => ({ id: s.id, title: SIGNALS[s.code], severity: s.severity, partner: partnerRef(s.partner), evidence: s.evidence, createdAt: s.createdAt })),
  };
  if (seesMoney) {
    const [entries, invoices, paid] = await Promise.all([
      describeEntries(db), db.clientInvoice.findMany({ include: { payments: true } }), db.payout.aggregate({ where: { status: 'PAID', paidOn: { gte: monthStart } }, _sum: { gross: true } }),
    ]);
    const sum = (...st) => entries.filter((e) => st.includes(e.state)).reduce((n, e) => n + e.amount, 0);
    out.money = {
      clientDue: invoices.reduce((n, i) => n + invoiceView(i).due, 0), waiting: sum('WAITING'), ready: sum('READY'), inPayout: sum('IN_PAYOUT'), toRecover: -sum('DEDUCT'), paidThisMonth: paid._sum.gross ?? 0,
    };
  }
  res.json(out);
});

// ---- partners -------------------------------------------------------------------------
staffRouter.get('/partners', async (req, res) => {
  const rows = await db.partner.findMany({ orderBy: { createdAt: 'desc' }, include: { _count: { select: { applications: true, leads: true } }, cases: { where: { status: 'OPEN' } }, bankAccounts: { where: { status: { in: ['PENDING', 'VERIFIED'] } } } } });
  res.json(rows.map((p) => ({
    ...partnerRef(p), phone: p.phone, email: p.email, city: p.city, status: p.status, statusNote: p.statusNote, gstin: p.gstin, panLast4: p.panLast4, tdsBp: p.tdsBp, createdAt: p.createdAt,
    referrals: p._count.applications, leads: p._count.leads, openCase: p.cases[0]?.code ?? null,
    bank: p.bankAccounts.map((b) => ({ id: b.id, holder: b.holder, last4: b.last4, ifsc: b.ifsc, status: b.status, usableFrom: b.usableFrom })),
  })));
});

staffRouter.post('/partners/:id/status', MONEY, async (req, res) => {
  const d = parse(z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'REJECTED']), note: optText() }), req.body);
  await change(async (tx) => {
    const p = await tx.partner.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound();
    const allowed = { PENDING: ['ACTIVE', 'REJECTED'], ACTIVE: ['SUSPENDED'], SUSPENDED: ['ACTIVE'], REJECTED: [] };
    if (!allowed[p.status].includes(d.status)) throw conflict(`A ${p.status.toLowerCase()} partner cannot become ${d.status.toLowerCase()}.`);
    if (d.status === 'ACTIVE' && !p.panHash) throw conflict('The partner has not entered their PAN yet.');
    if (d.status !== 'ACTIVE' && !d.note) throw bad('Say why.', 'note');
    await tx.partner.update({ where: { id: p.id }, data: { status: d.status, statusNote: d.note ?? null, ...(d.status === 'ACTIVE' && !p.verifiedAt ? { verifiedAt: new Date(), verifiedById: req.user.id } : {}) } });
    await audit(tx, req.ctx, `Partner ${d.status.toLowerCase()}`, 'Partner', p.id, `${p.code}${d.note ? `: ${d.note}` : ''}`);
    if (d.status === 'ACTIVE') await checkPartnerContact(tx, req.ctx, p);
  });
  ok(res);
});

// Showing a PAN or a full account number is itself recorded.
staffRouter.post('/partners/:id/pan', MONEY, async (req, res) => {
  const p = await db.partner.findUnique({ where: { id: req.params.id } });
  if (!p?.panEnc) throw notFound('No PAN on this partner.');
  await change((tx) => audit(tx, req.ctx, 'PAN viewed', 'Partner', p.id, p.code));
  res.json({ pan: decrypt(p.panEnc) });
});

staffRouter.post('/partners/:id/tds', FOUNDER, async (req, res) => {
  const d = parse(z.object({ percent: z.coerce.number({ error: 'Enter the TDS percent.' }).min(0).max(30) }), req.body);
  await change(async (tx) => {
    const p = await tx.partner.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound();
    await tx.partner.update({ where: { id: p.id }, data: { tdsBp: Math.round(d.percent * 100) } });
    await audit(tx, req.ctx, 'TDS rate changed', 'Partner', p.id, `${p.code}: ${p.tdsBp / 100}% to ${d.percent}%`);
  });
  ok(res);
});

staffRouter.post('/bank-accounts/:id/account', MONEY, async (req, res) => {
  const b = await db.partnerBankAccount.findUnique({ where: { id: req.params.id }, include: { partner: true } });
  if (!b) throw notFound();
  await change((tx) => audit(tx, req.ctx, 'Bank account viewed', 'Partner', b.partnerId, `${b.partner.code}, ending ${b.last4}`));
  res.json({ holder: b.holder, account: decrypt(b.accountEnc), ifsc: b.ifsc });
});

staffRouter.post('/bank-accounts/:id/decide', MONEY, async (req, res) => {
  const d = parse(z.object({ verified: z.boolean(), note: optText() }), req.body);
  await change(async (tx) => {
    const b = await tx.partnerBankAccount.findUnique({ where: { id: req.params.id }, include: { partner: true } });
    if (!b) throw notFound();
    if (b.status !== 'PENDING') throw conflict('This bank account was already decided.');
    if (d.verified) {
      const old = await tx.partnerBankAccount.updateMany({ where: { partnerId: b.partnerId, status: 'VERIFIED' }, data: { status: 'REPLACED' } });
      // A changed account waits, so a hijacked login cannot redirect the next payout.
      const usableFrom = new Date(Date.now() + (old.count ? policy.bankWaitHours * 3_600_000 : 0));
      await tx.partnerBankAccount.update({ where: { id: b.id }, data: { status: 'VERIFIED', verifiedById: req.user.id, verifiedAt: new Date(), usableFrom } });
    } else {
      if (!d.note) throw bad('Say why.', 'note');
      await tx.partnerBankAccount.update({ where: { id: b.id }, data: { status: 'REJECTED', verifiedById: req.user.id, verifiedAt: new Date() } });
    }
    await audit(tx, req.ctx, d.verified ? 'Bank account verified' : 'Bank account refused', 'Partner', b.partnerId, `${b.partner.code}, ending ${b.last4}${d.note ? `: ${d.note}` : ''}`);
  });
  ok(res);
});

// ---- clients and leads ---------------------------------------------------------------------
staffRouter.get('/clients', async (req, res) => {
  const [rows, claims] = await Promise.all([
    db.client.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { requirements: true } } } }),
    db.ownershipClaim.findMany({ where: { subjectType: 'CLIENT', status: 'ACTIVE', endsAt: { gt: new Date() } }, include: { partner: true } }),
  ]);
  const owner = new Map(claims.map((c) => [c.subjectId, { ...partnerRef(c.partner), until: c.endsAt }]));
  res.json(rows.map((c) => ({ id: c.id, code: c.code, name: c.name, gstin: c.gstin, domain: c.domain, contactName: c.contactName, phone: c.phone, email: c.email, city: c.city, teamlinkRef: c.teamlinkRef, jobs: c._count.requirements, owner: owner.get(c.id) ?? null })));
});

const clientBody = z.object({ name: text('the company name', 160), gstin: optGstin, domain: optText(120), contactName: optText(120), phone: phone.optional(), email: optEmail, city: optText(80), teamlinkRef: optText(40), confirmNew: bool.optional() });
staffRouter.post('/clients', HIRING, async (req, res) => {
  const { confirmNew, ...d } = parse(clientBody, { ...req.body, phone: req.body?.phone || undefined });
  const row = await change(async (tx) => {
    const same = await clientMatches(tx, { companyName: d.name, ...d });
    if (d.gstin && same.some((c) => c.gstin === d.gstin)) throw conflict('A client with this GSTIN already exists.', { field: 'gstin' });
    if (same.length && !confirmNew) throw conflict(`This looks like ${same.map((c) => `${c.name} (${c.code})`).join(', ')}.`, { needsConfirm: true });
    const c = await tx.client.create({ data: { ...d, code: await nextCode(tx, 'client', 'CLI', 4), nameKey: companyKey(d.name), domain: domainKey(d.domain), phoneKey: phoneKey(d.phone) } });
    await audit(tx, req.ctx, 'Client added', 'Client', c.id, `${c.code}: ${c.name}`);
    return c;
  });
  res.status(201).json({ id: row.id, code: row.code });
});

staffRouter.get('/leads', HIRING, async (req, res) => {
  const rows = await db.clientLead.findMany({ include: { partner: true, client: true }, orderBy: { createdAt: 'desc' }, take: 500 });
  res.json(await Promise.all(rows.map(async (l) => ({
    id: l.id, code: l.code, companyName: l.companyName, gstin: l.gstin, domain: l.domain, contactName: l.contactName, phone: l.phone, email: l.email, city: l.city, note: l.note, status: l.status, reviewNote: l.reviewNote, createdAt: l.createdAt,
    partner: partnerRef(l.partner), client: l.client && { code: l.client.code, name: l.client.name },
    matches: l.status === 'SUBMITTED' ? (await clientMatches(db, l)).map((c) => ({ id: c.id, code: c.code, name: c.name, gstin: c.gstin })) : [],
  }))));
});
staffRouter.post('/leads/:id/accept', HIRING, async (req, res) => {
  const d = parse(z.object({ clientId: id.optional(), note: note('what you checked in TeamLink') }), req.body);
  const c = await change((tx) => acceptLead(tx, req.ctx, req.params.id, d));
  ok(res, { client: c.code });
});
staffRouter.post('/leads/:id/reject', HIRING, async (req, res) => {
  const d = parse(z.object({ note: note('why'), clientId: id.optional() }), req.body);
  await change(async (tx) => {
    const l = await tx.clientLead.findUnique({ where: { id: req.params.id } });
    if (!l) throw notFound();
    if (l.status !== 'SUBMITTED') throw conflict('This client lead was already decided.');
    if (d.clientId && !await tx.client.findUnique({ where: { id: d.clientId } })) throw notFound('Client not found.');
    await tx.clientLead.update({ where: { id: l.id }, data: { status: 'REJECTED', clientId: d.clientId, reviewNote: d.note, reviewedById: req.user.id, reviewedAt: new Date() } });
    await audit(tx, req.ctx, 'Client lead rejected', 'ClientLead', l.id, `${l.code}: ${d.note}`);
  });
  ok(res);
});

// ---- jobs --------------------------------------------------------------------------------------
staffRouter.get('/jobs', async (req, res) => {
  const rows = await db.requirement.findMany({ include: { client: true, shares: { include: { partner: true } }, _count: { select: { applications: true } } }, orderBy: { createdAt: 'desc' } });
  res.json(rows.map((j) => ({
    id: j.id, code: j.code, title: j.title, department: j.department, location: j.location, experience: j.experience, salary: j.salaryText, description: j.description, openings: j.openings, status: j.status,
    openToAll: j.openToAll, showClientName: j.showClientName, client: { id: j.client.id, name: j.client.name }, sharedWith: j.shares.map((s) => partnerRef(s.partner)), applications: j._count.applications, createdAt: j.createdAt,
  })));
});
const jobBody = z.object({
  clientId: id, title: text('the job title'), department: optText(80), location: optText(80), experience: optText(60), salaryText: optText(80), description: optText(4000),
  openings: z.coerce.number().int().min(1).max(500).default(1), openToAll: bool.default(false), showClientName: bool.default(false), teamlinkRef: optText(40),
});
staffRouter.post('/jobs', HIRING, async (req, res) => {
  const d = parse(jobBody, req.body);
  const row = await change(async (tx) => {
    if (!await tx.client.findUnique({ where: { id: d.clientId } })) throw notFound('Client not found.');
    const j = await tx.requirement.create({ data: { ...d, code: await nextCode(tx, 'job', 'JOB', 4), createdById: req.user.id } });
    await audit(tx, req.ctx, 'Job added', 'Requirement', j.id, `${j.code}: ${j.title}`);
    return j;
  });
  res.status(201).json({ id: row.id, code: row.code });
});
staffRouter.put('/jobs/:id/sharing', HIRING, async (req, res) => {
  const d = parse(z.object({ partnerIds: z.array(id).max(500), openToAll: z.boolean(), showClientName: z.boolean(), status: z.enum(['OPEN', 'CLOSED']) }), req.body);
  await change(async (tx) => {
    const j = await tx.requirement.findUnique({ where: { id: req.params.id } });
    if (!j) throw notFound();
    const partners = await tx.partner.findMany({ where: { id: { in: d.partnerIds }, status: 'ACTIVE', role: { in: ['FR', 'CR'] } } });
    await tx.jobShare.deleteMany({ where: { requirementId: j.id, NOT: { partnerId: { in: partners.map((p) => p.id) } } } });
    await tx.jobShare.createMany({ data: partners.map((p) => ({ requirementId: j.id, partnerId: p.id })), skipDuplicates: true });
    await tx.requirement.update({ where: { id: j.id }, data: { openToAll: d.openToAll, showClientName: d.showClientName, status: d.status } });
    await audit(tx, req.ctx, 'Job sharing changed', 'Requirement', j.id, `${j.code}: ${d.status}, ${partners.map((p) => p.code).join(', ') || 'no partners'}${d.openToAll ? ', open to all referrers' : ''}`);
  });
  ok(res);
});

// ---- applications ------------------------------------------------------------------------------
staffRouter.get('/applications', async (req, res) => {
  const rows = await db.application.findMany({
    include: { candidate: true, partner: true, invoice: true, requirement: { include: { client: true } }, consents: { orderBy: { createdAt: 'desc' } } }, orderBy: { updatedAt: 'desc' }, take: 1000,
  });
  const claims = await db.ownershipClaim.findMany({ where: { subjectType: 'CANDIDATE', subjectId: { in: rows.map((r) => r.candidateId) }, status: { in: ['PENDING', 'ACTIVE'] } } });
  const claimOf = new Map(claims.map((c) => [c.subjectId, c]));
  res.json(rows.map((a) => {
    const answered = a.consents.filter((c) => c.status !== 'PENDING').sort((x, y) => y.respondedAt - x.respondedAt)[0];
    const claim = claimOf.get(a.candidateId);
    return {
      id: a.id, code: a.code, stage: a.stage, next: NEXT[a.stage], frozen: a.frozen ? a.frozenReason : null, createdAt: a.createdAt, joiningDate: a.joiningDate, leftOn: a.leftOn,
      candidate: { code: a.candidate.code, name: a.candidate.name, phone: a.candidate.phone, email: a.candidate.email, city: a.candidate.city, experience: a.candidate.experience },
      job: { code: a.requirement.code, title: a.requirement.title, client: a.requirement.client.name }, partner: partnerRef(a.partner), resumeId: a.resumeId, joiningProofId: a.joiningProofId, invoice: a.invoice?.number ?? null,
      consent: answered?.status ?? (a.consents.length ? 'SENT' : 'NOT_SENT'), claim: claim ? { id: claim.id, status: claim.status, until: claim.endsAt } : null,
    };
  }));
});
staffRouter.get('/applications/:id/history', async (req, res) => {
  const rows = await db.stageEvent.findMany({ where: { applicationId: req.params.id }, orderBy: { createdAt: 'asc' } });
  const who = await names(rows.map((r) => r.actorId));
  res.json(rows.map((r) => ({ from: r.from, to: r.to, note: r.note, by: who(r.actorId) ?? 'Partner or referral page', at: r.createdAt })));
});
staffRouter.post('/applications/:id/consent-link', HIRING, async (req, res) => res.json(await change((tx) => newConsentLink(tx, req.ctx, req.params.id))));
staffRouter.post('/applications/:id/stage', HIRING, async (req, res) => {
  const d = parse(z.object({ to: z.enum(['SCREENING', 'INTERVIEW', 'SELECTED', 'REJECTED']), note: optText() }), req.body);
  await change((tx) => moveStage(tx, req.ctx, req.params.id, d.to, d.note));
  ok(res);
});
staffRouter.post('/applications/:id/join', HIRING, upload.single('file'), async (req, res) => {
  const d = parse(z.object({ joiningDate: day('the joining date'), offeredCtc: money('the yearly CTC') }), req.body);
  if (d.joiningDate > today()) throw bad('Record the joining on or after the day itself.', 'joiningDate');
  const proof = await storeFile(req.file, PROOF, req.user.id);
  try {
    await change((tx) => recordJoining(tx, req.ctx, req.params.id, d, proof));
  } catch (err) {
    await discardFile(proof);
    throw err;
  }
  ok(res);
});
staffRouter.post('/applications/:id/leave', HIRING, async (req, res) => {
  const d = parse(z.object({ leftOn: day('the last working day'), note: note('why they left') }), req.body);
  await change((tx) => recordLeaving(tx, req.ctx, req.params.id, d));
  ok(res);
});
staffRouter.post('/claims/:id/decide', HIRING, async (req, res) => {
  const d = parse(z.object({ isNew: z.boolean(), note: optText() }), req.body);
  await change((tx) => decideClaim(tx, req.ctx, req.params.id, d));
  ok(res);
});
staffRouter.get('/files/:id', allow('SUPER_ADMIN', 'RECRUITER', 'FINANCE', 'FRAUD_REVIEWER'), async (req, res) => {
  const f = await db.storedFile.findUnique({ where: { id: req.params.id } });
  if (!f) throw notFound();
  const app = await db.application.findFirst({ where: { OR: [{ resumeId: f.id }, { joiningProofId: f.id }] } });
  if (!app) throw notFound();
  if (app.resumeId === f.id && req.user.role === 'FINANCE') throw forbidden();
  await change((tx) => audit(tx, req.ctx, app.resumeId === f.id ? 'Resume opened' : 'Joining proof opened', 'Application', app.id, app.code));
  sendFile(res, f);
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
  res.json(rows.map((d) => ({ id: d.id, code: d.code, status: d.status, reason: d.reason, resolution: d.resolution, createdAt: d.createdAt, raisedBy: partnerRef(d.partner), owner: d.claim ? partnerRef(d.claim.partner) : null, canUphold: !!d.claim && ['PENDING', 'ACTIVE'].includes(d.claim.status), about: about(d) })));
});
staffRouter.post('/disputes/:id/resolve', FRAUD, async (req, res) => {
  const d = parse(z.object({ uphold: z.boolean(), resolution: note('the reason for your decision', 5) }), req.body);
  await change((tx) => resolveDispute(tx, req.ctx, req.params.id, d));
  ok(res);
});

staffRouter.get('/fraud', FRAUD, async (req, res) => {
  const [cases, loose] = await Promise.all([
    db.fraudCase.findMany({ include: { partner: true, signals: { orderBy: { createdAt: 'asc' } } }, orderBy: { createdAt: 'desc' } }),
    db.fraudSignal.findMany({ where: { caseId: null }, include: { partner: true }, orderBy: { createdAt: 'desc' }, take: 200 }),
  ]);
  const who = await names(cases.map((c) => c.decidedById));
  const view = (s) => ({ id: s.id, title: SIGNALS[s.code], severity: s.severity, evidence: s.evidence, createdAt: s.createdAt });
  res.json({
    cases: cases.map((c) => ({ id: c.id, code: c.code, status: c.status, decision: c.decision, decidedBy: who(c.decidedById), decidedAt: c.decidedAt, createdAt: c.createdAt, partner: { ...partnerRef(c.partner), status: c.partner.status }, signals: c.signals.map(view) })),
    signals: loose.map((s) => ({ ...view(s), partner: partnerRef(s.partner) })),
  });
});
staffRouter.post('/fraud/:id/decide', FRAUD, async (req, res) => {
  const d = parse(z.object({ confirmed: z.boolean(), decision: note('what you checked and why', 10) }), req.body);
  await change(async (tx) => {
    const c = await tx.fraudCase.findUnique({ where: { id: req.params.id }, include: { partner: true, signals: true } });
    if (!c) throw notFound();
    if (c.status !== 'OPEN') throw conflict('This case was already decided.');
    const me = req.user;
    const involved = me.email === c.partner.email || (me.phoneKey && me.phoneKey === c.partner.phoneKey) || c.signals.some((s) => s.code === 'STAFF_CONTACT' && s.dedupeKey.endsWith(`:${me.id}`))
      || (me.bankHash && await tx.partnerBankAccount.findFirst({ where: { partnerId: c.partnerId, accountHash: me.bankHash } }));
    if (involved) throw forbidden('This case involves you, so another reviewer must decide it.');
    await tx.fraudCase.update({ where: { id: c.id }, data: { status: d.confirmed ? 'CONFIRMED' : 'CLEARED', decision: d.decision, decidedById: me.id, decidedAt: new Date() } });
    if (d.confirmed && c.partner.status === 'ACTIVE') await tx.partner.update({ where: { id: c.partnerId }, data: { status: 'SUSPENDED', statusNote: `Fraud case ${c.code}` } });
    await audit(tx, req.ctx, d.confirmed ? 'Fraud confirmed, partner suspended' : 'Fraud case cleared', 'FraudCase', c.id, `${c.code}: ${d.decision}`);
  });
  ok(res);
});

// ---- commission rules --------------------------------------------------------------------------------
staffRouter.get('/rules', MONEY, async (req, res) => {
  const rows = await db.commissionRule.findMany({ orderBy: [{ role: 'asc' }, { version: 'desc' }] });
  const who = await names(rows.flatMap((r) => [r.createdById, r.decidedById]));
  res.json(rows.map((r) => ({ ...r, createdBy: who(r.createdById), decidedBy: who(r.decidedById), mine: r.createdById === req.user.id })));
});
const ruleBody = z.discriminatedUnion('basis', [
  z.object({ basis: z.literal('FIXED'), amount: money('the fixed amount') }),
  z.object({ basis: z.enum(['PERCENT_CTC', 'PERCENT_FEE']), percent: z.coerce.number({ error: 'Enter the percent.' }).min(0.01, 'Enter the percent.').max(100, 'The percent cannot be above 100.') }),
], { error: 'Choose how the commission is calculated.' });
staffRouter.post('/rules', MONEY, async (req, res) => {
  const common = parse(z.object({ role: z.enum(['CAP', 'FR', 'CR']), guaranteeDays: z.coerce.number({ error: 'Enter the guarantee days.' }).int().min(0).max(730), effectiveFrom: day('the start date') }), req.body);
  const d = parse(ruleBody, req.body);
  await change(async (tx) => {
    const last = await tx.commissionRule.findFirst({ where: { role: common.role }, orderBy: { version: 'desc' } });
    const r = await tx.commissionRule.create({
      data: { ...common, version: (last?.version ?? 0) + 1, basis: d.basis, fixedAmount: d.basis === 'FIXED' ? d.amount : null, percentBp: d.basis === 'FIXED' ? null : Math.round(d.percent * 100), createdById: req.user.id },
    });
    await audit(tx, req.ctx, 'Commission rule proposed', 'CommissionRule', r.id, `${r.role} v${r.version}`);
  });
  res.status(201).json({ ok: true });
});
staffRouter.post('/rules/:id/decide', MONEY, async (req, res) => {
  const d = parse(z.object({ approve: z.boolean() }), req.body);
  await change(async (tx) => {
    const r = await tx.commissionRule.findUnique({ where: { id: req.params.id } });
    if (!r) throw notFound();
    if (r.status !== 'DRAFT') throw conflict('This rule was already decided.');
    if (r.createdById === req.user.id) throw conflict('You proposed this rule, so another person must decide it.');
    await tx.commissionRule.update({ where: { id: r.id }, data: { status: d.approve ? 'APPROVED' : 'REJECTED', decidedById: req.user.id, decidedAt: new Date() } });
    await audit(tx, req.ctx, d.approve ? 'Commission rule approved' : 'Commission rule rejected', 'CommissionRule', r.id, `${r.role} v${r.version}`);
  });
  ok(res);
});

// ---- invoices and payouts ----------------------------------------------------------------------------------
staffRouter.get('/finance', MONEY, async (req, res) => {
  const [toInvoice, invoices, entries, payouts] = await Promise.all([
    db.application.findMany({ where: { stage: 'JOINED', invoice: null }, include: { candidate: true, requirement: { include: { client: true } } }, orderBy: { joiningDate: 'asc' } }),
    db.clientInvoice.findMany({ include: { client: true, payments: { orderBy: { receivedOn: 'asc' } }, application: { include: { candidate: true, requirement: true } } }, orderBy: { createdAt: 'desc' } }),
    describeEntries(db),
    db.payout.findMany({ include: { partner: true, bankAccount: true, lines: { include: { entry: { include: { application: { include: { candidate: true } } } } } } }, orderBy: { createdAt: 'desc' } }),
  ]);
  const who = await names(payouts.flatMap((p) => [p.preparedById, p.approvedById, p.paidById]));
  const partners = new Map(entries.map((e) => [e.partnerId, e.partner]));
  const balances = await Promise.all([...partners.values()].map(async (p) => {
    const mine = entries.filter((e) => e.partnerId === p.id);
    const sum = (...st) => mine.filter((e) => st.includes(e.state)).reduce((n, e) => n + e.amount, 0);
    return { partner: partnerRef(p), waiting: sum('WAITING'), ready: sum('READY', 'DEDUCT'), inPayout: sum('IN_PAYOUT'), paid: sum('PAID', 'RECOVERED'), blocks: (await partnerBlocks(db, p)).reasons };
  }));
  res.json({
    toInvoice: toInvoice.map((a) => ({ id: a.id, code: a.code, candidate: a.candidate.name, job: a.requirement.title, client: a.requirement.client.name, joiningDate: a.joiningDate, offeredCtc: a.offeredCtc, joiningProofId: a.joiningProofId })),
    invoices: invoices.map((i) => ({ id: i.id, number: i.number, client: i.client.name, candidate: i.application.candidate.name, job: i.application.requirement.title, fee: i.fee, gst: i.gst, total: i.total, invoiceDate: i.invoiceDate, ...invoiceView(i), payments: i.payments.map((p) => ({ amount: p.amount, receivedOn: p.receivedOn, reference: p.reference })) })),
    entries: entries.map((e) => ({ id: e.id, type: e.type, partner: partnerRef(e.partner), application: e.application.code, candidate: e.application.candidate.name, rule: `${e.rule.role} v${e.rule.version}`, amount: e.amount, holdUntil: e.holdUntil, state: e.state, reasons: e.reasons })),
    balances,
    payouts: payouts.map((p) => ({
      id: p.id, number: p.number, partner: partnerRef(p.partner), bank: { id: p.bankAccountId, last4: p.bankAccount.last4 }, gross: p.gross, gst: p.gst, tds: p.tds, net: p.net, status: p.status, createdAt: p.createdAt, paidOn: p.paidOn, reference: p.reference, cancelReason: p.cancelReason,
      preparedBy: who(p.preparedById), approvedBy: who(p.approvedById), paidBy: who(p.paidById), iPrepared: p.preparedById === req.user.id, iApproved: p.approvedById === req.user.id,
      lines: p.lines.map((l) => ({ application: l.entry.application.code, candidate: l.entry.application.candidate.name, amount: l.amount })),
    })),
  });
});
staffRouter.post('/applications/:id/invoice', MONEY, async (req, res) => {
  const d = parse(z.object({ fee: money('the fee before GST'), invoiceDate: day('the invoice date') }), req.body);
  if (d.invoiceDate > today()) throw bad('The invoice date is in the future.', 'invoiceDate');
  const inv = await change((tx) => raiseInvoice(tx, req.ctx, req.params.id, d));
  res.status(201).json({ number: inv.number });
});
staffRouter.post('/invoices/:id/payments', MONEY, async (req, res) => {
  const d = parse(z.object({ amount: money('the amount received'), receivedOn: day('the date received'), reference: text('the bank reference (UTR)', 60, 4) }), req.body);
  await change((tx) => recordPayment(tx, req.ctx, req.params.id, d));
  res.status(201).json({ ok: true });
});
staffRouter.post('/partners/:id/payouts', MONEY, async (req, res) => {
  const p = await change((tx) => preparePayout(tx, req.ctx, req.params.id));
  res.status(201).json({ id: p.id, number: p.number });
});
staffRouter.post('/payouts/:id/approve', MONEY, async (req, res) => { await change((tx) => approvePayout(tx, req.ctx, req.params.id)); ok(res); });
staffRouter.post('/payouts/:id/pay', MONEY, async (req, res) => {
  const d = parse(z.object({ paidOn: day('the payment date'), reference: text('the bank reference (UTR)', 60, 4) }), req.body);
  await change((tx) => payPayout(tx, req.ctx, req.params.id, d));
  ok(res);
});
staffRouter.post('/payouts/:id/cancel', MONEY, async (req, res) => {
  const d = parse(z.object({ reason: note('why') }), req.body);
  await change((tx) => cancelPayout(tx, req.ctx, req.params.id, d.reason));
  ok(res);
});

// ---- reports -------------------------------------------------------------------------------------------------
const REPORTS = {
  partners: async () => {
    const [partners, entries] = await Promise.all([
      db.partner.findMany({ include: { submissions: true, applications: true, leads: true, cases: true }, orderBy: { code: 'asc' } }), describeEntries(db),
    ]);
    return partners.map((p) => {
      const joined = p.applications.filter((a) => a.joiningDate).length;
      const sum = (f) => entries.filter((e) => e.partnerId === p.id && f(e)).reduce((n, e) => n + e.amount, 0);
      return {
        Code: p.code, Name: p.name, Role: p.role, Status: p.status, Referrals: p.submissions.length, 'Not credited': p.submissions.filter((s) => s.outcome !== 'ACCEPTED').length, 'Client leads': p.leads.length,
        Joined: joined, Left: p.applications.filter((a) => a.stage === 'LEFT').length, 'Commission (₹)': sum((e) => e.state !== 'CANCELLED') / 100, 'Paid (₹)': sum((e) => ['PAID', 'RECOVERED'].includes(e.state)) / 100, 'Fraud cases': p.cases.length,
      };
    });
  },
  'client-dues': async () => {
    const rows = await db.clientInvoice.findMany({ include: { client: true, payments: true }, orderBy: { invoiceDate: 'asc' } });
    return rows.map((i) => ({ i, ...invoiceView(i) })).filter((x) => x.due > 0).map(({ i, paid, due }) => {
      const age = Math.round((today() - i.invoiceDate) / 86_400_000);
      return { Invoice: i.number, Client: i.client.name, Date: ymd(i.invoiceDate), 'Total (₹)': i.total / 100, 'Received (₹)': paid / 100, 'Due (₹)': due / 100, 'Days old': age, Ageing: age <= 30 ? '0 to 30' : age <= 60 ? '31 to 60' : age <= 90 ? '61 to 90' : 'Over 90' };
    });
  },
  payouts: async () => {
    const rows = await db.payout.findMany({ include: { partner: true }, orderBy: { createdAt: 'desc' } });
    const who = await names(rows.flatMap((p) => [p.preparedById, p.approvedById, p.paidById]));
    return rows.map((p) => ({
      Payout: p.number, Partner: `${p.partner.code} ${p.partner.name}`, Status: p.status, 'Commission (₹)': p.gross / 100, 'GST (₹)': p.gst / 100, 'TDS (₹)': p.tds / 100, 'Net (₹)': p.net / 100,
      Prepared: who(p.preparedById), Approved: who(p.approvedById), Paid: who(p.paidById), 'Paid on': p.paidOn ? ymd(p.paidOn) : null, Reference: p.reference,
    }));
  },
  joinings: async () => {
    const rows = await db.application.findMany({ where: { NOT: { joiningDate: null } }, include: { candidate: true, partner: true, requirement: { include: { client: true } }, entries: { include: { rule: true } } }, orderBy: { joiningDate: 'desc' } });
    return rows.map((a) => {
      const until = a.entries[0] && addDays(a.joiningDate, a.entries[0].rule.guaranteeDays);
      return { Application: a.code, Candidate: a.candidate.name, Job: a.requirement.title, Client: a.requirement.client.name, Partner: `${a.partner.code} ${a.partner.name}`, Joined: ymd(a.joiningDate), 'Guarantee until': until ? ymd(until) : null, Left: a.leftOn ? ymd(a.leftOn) : null, 'Net commission (₹)': a.entries.reduce((n, e) => n + e.amount, 0) / 100 };
    });
  },
};
staffRouter.get('/reports/:name', MONEY, async (req, res) => {
  if (!Object.hasOwn(REPORTS, req.params.name)) throw notFound();
  const rows = await REPORTS[req.params.name]();
  if (req.query.format !== 'csv') return res.json(rows);
  await change((tx) => audit(tx, req.ctx, 'Report downloaded', 'Report', req.params.name, `${rows.length} rows`));
  res.attachment(`${req.params.name}-${ymd(today())}.csv`);
  return res.type('text/csv; charset=utf-8').send(toCsv(rows));
});

// ---- audit log and staff -------------------------------------------------------------------------------------
staffRouter.get('/audit', FRAUD, async (req, res) => {
  const before = Number(req.query.before) || undefined;
  const q = String(req.query.q || '').trim();
  const like = { contains: q, mode: 'insensitive' };
  res.json(await db.auditLog.findMany({
    where: { ...(before ? { seq: { lt: before } } : {}), ...(q ? { OR: [{ action: like }, { actorName: like }, { detail: like }] } : {}) },
    orderBy: { seq: 'desc' }, take: 100, select: { seq: true, at: true, actorName: true, action: true, entity: true, detail: true, ip: true },
  }));
});
staffRouter.post('/audit/verify', FRAUD, async (req, res) => res.json(await verifyChain(db)));

staffRouter.get('/users', FOUNDER, async (req, res) => {
  const rows = await db.user.findMany({ where: { partnerId: null }, orderBy: { createdAt: 'asc' } });
  res.json(rows.map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, status: u.status, twoStep: !!u.mfaEnabledAt, lastLoginAt: u.lastLoginAt, bankOnFile: !!u.bankHash })));
});
staffRouter.post('/users', FOUNDER, async (req, res) => {
  const d = parse(z.object({ name: text('the name'), email, phone, role: z.enum(['SUPER_ADMIN', 'RECRUITER', 'FINANCE', 'FRAUD_REVIEWER'], { error: 'Choose a role.' }), salaryAccount: z.preprocess((v) => String(v ?? '').replace(/\s/g, '') || undefined, z.string().regex(/^\d{9,18}$/, 'Enter a correct account number.').optional()) }), req.body);
  const temp = tempPassword();
  const passwordHash = await hashPassword(temp);
  await change(async (tx) => {
    if (await tx.user.findUnique({ where: { email: d.email } })) throw conflict('A login with this email already exists.', { field: 'email' });
    const u = await tx.user.create({ data: { name: d.name, email: d.email, phoneKey: phoneKey(d.phone), role: d.role, passwordHash, mustChangePassword: true, bankHash: d.salaryAccount ? lookupHash('bank', d.salaryAccount) : null } });
    await audit(tx, req.ctx, 'Staff login created', 'User', u.id, `${u.email}: ${u.role}`);
    const partners = await tx.partner.findMany({ where: { OR: [{ phoneKey: u.phoneKey }, { emailKey: emailKey(d.email) }, ...(u.bankHash ? [{ bankAccounts: { some: { accountHash: u.bankHash } } }] : [])] }, include: { bankAccounts: true } });
    for (const p of partners) {
      await checkPartnerContact(tx, req.ctx, p);
      for (const b of p.bankAccounts) await checkBankAccount(tx, req.ctx, p, b);
    }
  });
  res.status(201).json({ temporaryPassword: temp });
});
staffRouter.post('/users/:id/reset', FOUNDER, async (req, res) => {
  const temp = tempPassword();
  const passwordHash = await hashPassword(temp);
  await change(async (tx) => {
    const u = await tx.user.findUnique({ where: { id: req.params.id } });
    if (!u) throw notFound();
    if (u.id === req.user.id) throw conflict('Change your own password from your account page.');
    await tx.user.update({ where: { id: u.id }, data: { passwordHash, mustChangePassword: true, failedLogins: 0, lockedUntil: null, mfaEnabledAt: null, mfaSecretEnc: null, mfaLastStep: null } });
    await endSessions(tx, u.id);
    await audit(tx, req.ctx, 'Password and two-step sign-in reset', 'User', u.id, u.email);
  });
  res.json({ temporaryPassword: temp });
});
staffRouter.post('/users/:id/status', FOUNDER, async (req, res) => {
  const d = parse(z.object({ status: z.enum(['ACTIVE', 'DISABLED']) }), req.body);
  await change(async (tx) => {
    const u = await tx.user.findFirst({ where: { id: req.params.id, partnerId: null } });
    if (!u) throw notFound();
    if (u.id === req.user.id) throw conflict('You cannot switch off your own login.');
    await tx.user.update({ where: { id: u.id }, data: { status: d.status } });
    if (d.status === 'DISABLED') await endSessions(tx, u.id);
    await audit(tx, req.ctx, `Staff login ${d.status.toLowerCase()}`, 'User', u.id, u.email);
  });
  ok(res);
});
