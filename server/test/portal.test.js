import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { lookupHash } from '../src/lib/crypto.js';
import { codeAt, stepNow } from '../src/lib/totp.js';
import { toCsv } from '../src/lib/csv.js';
import { app, browser, consent, consentLink, daysAgo, db, invoiced, partner, PASSWORD, pdf, person, refer, share, staff, toJoined, uniquePhone, world } from './helpers.js';
import request from 'supertest';

let w;
beforeEach(async () => { w = await world(); });
afterAll(() => db.$disconnect());

const signals = async (partnerId) => (await db.fraudSignal.findMany({ where: { partnerId } })).map((s) => s.code);
const openCase = (partnerId) => db.fraudCase.findFirst({ where: { partnerId, status: 'OPEN' } });

describe('signing in', () => {
  test('five wrong passwords lock the login, even for the right one', async () => {
    const p = await partner('FR');
    const b = browser();
    for (let i = 0; i < 5; i += 1) await b.post('/auth/partner/login', { email: p.user.email, password: 'wrong' }).expect(401);
    await b.post('/auth/partner/login', { email: p.user.email, password: PASSWORD }).expect(423);
  });

  test('a finance login needs its code, and a code works once', async () => {
    const b = browser();
    await b.post('/auth/staff/login', { email: w.fin1.user.email, password: PASSWORD }).expect(200);
    await b.get('/staff/finance').expect(403);
    await b.post('/auth/staff/code', { code: codeAt(w.fin1.secret, stepNow()) }).expect(400); // already used by the helper
    await b.get('/staff/finance').expect(403);
  });

  test('a finance login without two-step sign-in can do nothing until it is set up', async () => {
    const f = await db.user.create({ data: { name: 'New', email: 'new@teamlink.test', role: 'FINANCE', passwordHash: (await db.user.findFirst()).passwordHash } });
    const b = browser();
    const { body } = await b.post('/auth/staff/login', { email: f.email, password: PASSWORD }).expect(200);
    expect(body.step).toBe('enrol');
    await b.get('/staff/dashboard').expect(403);
    const { body: setup } = await b.post('/auth/staff/two-step/start', { password: PASSWORD }).expect(200);
    await b.post('/auth/staff/two-step/confirm', { code: codeAt(setup.secret, stepNow()) }).expect(200);
    await b.get('/staff/dashboard').expect(200);
  });

  test('a partner login does not open the staff area, and roles are enforced', async () => {
    const p = await partner('FR');
    await p.get('/staff/dashboard').expect(401);
    await browser().post('/auth/staff/login', { email: p.user.email, password: PASSWORD }).expect(401);
    await w.recruiter.get('/staff/finance').expect(403);
    await w.fin1.get('/staff/audit').expect(403);
    await w.fin1.get('/staff/users').expect(403);
  });

  test('a request from another site is refused', async () => {
    await request(app).post('/api/auth/staff/login').send({ email: 'a', password: 'b' }).expect(403);
  });

  test('registration waits for verification and needs a PAN first', async () => {
    const b = browser();
    await b.post('/auth/partner/register', { role: 'FR', name: 'Ravi', phone: uniquePhone(), email: 'ravi@mail.test', password: 'long enough 1', terms: true }).expect(201);
    await b.get('/partner/jobs').expect(403);
    const p = await db.partner.findFirst({ where: { name: 'Ravi' } });
    await w.fin1.post(`/staff/partners/${p.id}/status`, { status: 'ACTIVE' }).expect(409);
    await b.put('/partner/profile/tax', { pan: 'ABCPK1234L' }).expect(200);
    await w.fin1.post(`/staff/partners/${p.id}/status`, { status: 'ACTIVE' }).expect(200);
    await b.get('/partner/jobs').expect(200);
  });
});

describe('referrals and ownership', () => {
  test('the first partner keeps the candidate; the second gets a neutral answer', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    const first = await refer(w, a, who).expect(201);
    const second = await refer(w, b, { ...who, phone: `+91 ${who.phone}`, email: 'other@mail.test' }).expect(201);
    expect(second.body.message).toBe(first.body.message);
    const { body: list } = await b.get('/partner/referrals').expect(200);
    expect(list).toMatchObject([{ status: 'Not credited', canDispute: true }]);
    expect(JSON.stringify(list)).not.toMatch(/owned|another|CAN-/);
    expect(await db.application.count()).toBe(1);
  });

  test('two partners sending the same person at the same moment make one owner', async () => {
    const partners = await Promise.all([1, 2, 3, 4].map(() => partner('CR')));
    const who = person();
    await Promise.all(partners.map((p) => refer(w, p, who).expect(201)));
    expect(await db.ownershipClaim.count({ where: { subjectType: 'CANDIDATE' } })).toBe(1);
    expect(await db.application.count()).toBe(1);
    expect(await db.submission.count()).toBe(4);
  });

  test('referring yourself is blocked and opens a fraud case', async () => {
    const p = await partner('FR');
    await share(w, p);
    await refer(w, p, person({ phone: p.partner.phone })).expect(201);
    expect(await db.application.count()).toBe(0);
    expect(await signals(p.partner.id)).toContain('SELF_REFERRAL');
    expect(await openCase(p.partner.id)).toBeTruthy();
  });

  test('a phone that differs by one digit is flagged', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    await refer(w, a, person({ phone: '9876543210' })).expect(201);
    await refer(w, b, person({ phone: '9876543211' })).expect(201);
    expect(await signals(b.partner.id)).toEqual(['LOOKALIKE']);
  });

  test('a freelance recruiter sees only shared jobs, never the client name', async () => {
    const p = await partner('FR');
    await refer(w, p).expect(404);
    await share(w, p);
    const { body } = await p.get('/partner/jobs').expect(200);
    expect(body).toHaveLength(1);
    expect(body[0].client).toBeNull();
    expect(JSON.stringify(body)).not.toContain('Bright Mills');
  });

  test('a renamed program is not accepted as a resume', async () => {
    const p = await partner('CR');
    await p.post('/partner/referrals', { jobId: w.job.id, ...person() }, Buffer.from('MZ not a pdf')).expect(400);
    expect(await db.submission.count()).toBe(0);
  });

  test('a daily limit stops bulk sending and is flagged', async () => {
    const p = await partner('CR');
    await db.submission.createMany({ data: Array.from({ length: 25 }, (_, i) => ({ code: `X${i}`, partnerId: p.partner.id, requirementId: w.job.id, name: 'x', phone: 'x', email: 'x', outcome: 'DUPLICATE' })) });
    await refer(w, p).expect(429);
    expect(await signals(p.partner.id)).toContain('TOO_MANY');
  });

  test("a partner never reaches another partner's records", async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    await refer(w, a, who).expect(201);
    await refer(w, a, who).expect(201);
    const theirs = await db.submission.findFirst({ where: { outcome: 'DUPLICATE' } });
    await b.post('/partner/disputes', { submissionId: theirs.id, reason: 'This person is mine, honestly' }).expect(404);
    expect((await b.get('/partner/referrals')).body).toEqual([]);
    expect((await b.get('/partner/earnings')).body.entries).toEqual([]);
  });

  test('a dispute moves the candidate, and hides nothing already invoiced', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    await refer(w, a, who).expect(201);
    await refer(w, b, who).expect(201);
    const sub = await db.submission.findFirst({ where: { partnerId: b.partner.id } });
    await b.post('/partner/disputes', { submissionId: sub.id, reason: 'I spoke to this person first' }).expect(201);
    const d = await db.dispute.findFirst();
    await w.recruiter.post(`/staff/disputes/${d.id}/resolve`, { uphold: true, resolution: 'Call records agree' }).expect(403);
    await w.fraud.post(`/staff/disputes/${d.id}/resolve`, { uphold: true, resolution: 'Call records agree' }).expect(200);
    expect((await db.application.findFirst()).partnerId).toBe(b.partner.id);
    expect((await b.get('/partner/referrals')).body.filter((r) => r.stage)).toHaveLength(1);
  });

  test('the referral page works without a login, only for an active referrer', async () => {
    const p = await partner('CR');
    const { body } = await browser().get(`/public/refer/${p.partner.referralCode}`).expect(200);
    expect(JSON.stringify(body)).not.toContain('Bright Mills');
    await browser().post(`/public/refer/${p.partner.referralCode}`, { jobId: w.job.id, ...person() }).expect(201);
    expect((await db.application.findFirst()).partnerId).toBe(p.partner.id);
    await db.partner.update({ where: { id: p.partner.id }, data: { status: 'SUSPENDED' } });
    await browser().get(`/public/refer/${p.partner.referralCode}`).expect(404);
  });
});

describe('consent', () => {
  test('nothing moves without consent and an ownership check', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const a = await db.application.findFirst();
    await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to: 'SCREENING' }).expect(409);
    await consent(w, a.id, true);
    await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to: 'SCREENING' }).expect(409);
  });

  test('a refusal freezes the application and opens a case; the link cannot be reversed', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const a = await db.application.findFirst();
    const link = await consentLink(w, a.id);
    await browser().post(link, { agree: false }).expect(200);
    await browser().post(link, { agree: true }).expect(409);
    expect((await db.application.findFirst()).frozen).toBe(true);
    expect(await openCase(p.partner.id)).toBeTruthy();
    await w.recruiter.post(`/staff/applications/${a.id}/consent-link`).expect(409);
  });

  test('a new link cancels the old one, and a guess finds nothing', async () => {
    await refer(w, await partner('CR')).expect(201);
    const a = await db.application.findFirst();
    const old = await consentLink(w, a.id);
    await consentLink(w, a.id);
    await browser().get(old).expect(404);
    await browser().get('/public/consent/guess').expect(404);
  });

  test("consent answered from the partner's own network is flagged", async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    await consent(w, (await db.application.findFirst()).id, true); // the tests share one address
    expect(await signals(p.partner.id)).toContain('CONSENT_SAME_NETWORK');
  });
});

describe('clients', () => {
  const lead = (extra = {}) => ({ companyName: 'Sunrise Foods Pvt Ltd', contactName: 'Meena', phone: uniquePhone(), gstin: '36ABCDE1234F1Z5', ...extra });

  test('an accepted lead protects the partner; a second partner is not credited', async () => {
    const [a, b] = [await partner('CAP'), await partner('CAP')];
    await a.post('/partner/leads', lead()).expect(201);
    await b.post('/partner/leads', lead({ companyName: 'SUNRISE FOODS LIMITED', phone: uniquePhone() })).expect(201);
    const [l1, l2] = await db.clientLead.findMany({ orderBy: { createdAt: 'asc' } });
    await w.recruiter.post(`/staff/leads/${l1.id}/accept`, { note: 'Not in TeamLink' }).expect(200);
    const { body } = await w.recruiter.get('/staff/leads').expect(200);
    expect(body.find((l) => l.id === l2.id).matches).toHaveLength(1);
    const client = await db.client.findFirst({ where: { gstin: '36ABCDE1234F1Z5' } });
    await w.recruiter.post(`/staff/leads/${l2.id}/accept`, { note: 'x y z' }).expect(409);
    await w.recruiter.post(`/staff/leads/${l2.id}/accept`, { note: 'x y z', clientId: client.id }).expect(409);
  });

  test('a possible duplicate client needs a second look', async () => {
    const r = await w.recruiter.post('/staff/clients', { name: 'Bright Mills Limited' }).expect(409);
    expect(r.body.needsConfirm).toBe(true);
    await w.recruiter.post('/staff/clients', { name: 'Bright Mills Limited', confirmNew: true }).expect(201);
  });
});

describe('commission and payouts', () => {
  const payout = async (p, by = w.fin1) => by.post(`/staff/partners/${p.partner.id}/payouts`);
  const paid = { paidOn: daysAgo(0), reference: 'UTR0001' };

  test('one joining pays the recruiter and the client partner, through three different people', async () => {
    const [fr, cap] = [await partner('FR', { gstRegistered: true, gstin: '36ABCPX1234K1Z5' }), await partner('CAP')];
    await share(w, fr);
    await db.ownershipClaim.create({ data: { subjectType: 'CLIENT', subjectId: w.client.id, partnerId: cap.partner.id, status: 'ACTIVE', endsAt: new Date(Date.now() + 1e10) } });
    await refer(w, fr).expect(201);
    await db.fraudSignal.deleteMany();
    await invoiced(w);
    const entries = await db.commissionEntry.findMany({ orderBy: { amount: 'desc' } });
    expect(entries.map((e) => e.amount)).toEqual([3_000_000, 1_000_000]);

    const made = await payout(fr);
    expect(made.status).toBe(201);
    const row = await db.payout.findFirst();
    expect(row).toMatchObject({ gross: 3_000_000, gst: 540_000, tds: 300_000, net: 3_240_000 });
    await w.fin1.post(`/staff/payouts/${row.id}/approve`).expect(409);
    await w.fin2.post(`/staff/payouts/${row.id}/pay`, paid).expect(409);
    await w.fin2.post(`/staff/payouts/${row.id}/approve`).expect(200);
    await w.fin2.post(`/staff/payouts/${row.id}/pay`, paid).expect(409);
    await w.admin.post(`/staff/payouts/${row.id}/pay`, paid).expect(200);
    expect((await payout(fr)).status).toBe(409); // never twice
    const { body } = await cap.get('/partner/earnings').expect(200);
    expect(body.entries[0].label).toBe('Bright Mills Pvt Ltd: Sales Manager'); // not who joined
  });

  test('nothing is payable before the client pays in full and the guarantee ends', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const { inv } = await invoiced(w, { paid: false });
    expect((await payout(p)).status).toBe(409);
    await w.fin1.post(`/staff/invoices/${inv.id}/payments`, { amount: 117_999, receivedOn: daysAgo(1), reference: 'PART-1' }).expect(201);
    expect((await payout(p)).status).toBe(409);
    await w.fin1.post(`/staff/invoices/${inv.id}/payments`, { amount: 2, receivedOn: daysAgo(1), reference: 'PART-2' }).expect(400);
    await w.fin1.post(`/staff/invoices/${inv.id}/payments`, { amount: 1, receivedOn: daysAgo(1), reference: 'PART-2' }).expect(201);
    expect((await payout(p)).status).toBe(201);

    const q = await partner('CR');
    await refer(w, q).expect(201);
    await invoiced(w, { joined: daysAgo(89) });
    expect((await payout(q)).status).toBe(409);
  });

  test('a joining pressed twice makes one invoice and one commission', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const a = await toJoined(w);
    const body = { fee: 100_000, invoiceDate: daysAgo(100) };
    const codes = (await Promise.all([1, 2, 3].map(() => w.fin1.post(`/staff/applications/${a.id}/invoice`, body)))).map((r) => r.status);
    expect(codes.sort()).toEqual([201, 409, 409]);
    expect(await db.commissionEntry.count()).toBe(1);
  });

  test('leaving inside the guarantee cancels a payout that was being prepared', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const { app: a } = await invoiced(w);
    expect((await payout(p)).status).toBe(201);
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: daysAgo(40), note: 'Resigned' }).expect(200);
    expect((await db.payout.findFirst()).status).toBe('CANCELLED');
    expect((await payout(p)).status).toBe(409);
    expect((await p.get('/partner/earnings')).body.entries.map((e) => e.state)).toEqual(['CANCELLED', 'CANCELLED']);
  });

  test('commission already paid is taken back from the next payout', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const { app: a } = await invoiced(w);
    await payout(p);
    const first = await db.payout.findFirst();
    await w.fin2.post(`/staff/payouts/${first.id}/approve`).expect(200);
    await w.admin.post(`/staff/payouts/${first.id}/pay`, paid).expect(200);
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: daysAgo(40), note: 'Found out late' }).expect(200);
    await db.commissionRule.create({ data: { role: 'CR', basis: 'FIXED', fixedAmount: 800_000, status: 'APPROVED', guaranteeDays: 30, effectiveFrom: new Date('2020-01-01'), version: 2, createdById: 'a', decidedById: 'b' } });
    await refer(w, p).expect(201);
    await db.fraudSignal.deleteMany();
    await db.fraudCase.deleteMany();
    await invoiced(w);
    await db.fraudSignal.deleteMany();
    await db.fraudCase.deleteMany();
    expect((await payout(p)).status).toBe(201);
    expect((await db.payout.findFirst({ orderBy: { createdAt: 'desc' } })).gross).toBe(300_000);
  });

  test('a changed bank account waits 72 hours and stops a payout already in progress', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    await invoiced(w);
    await payout(p);
    const row = await db.payout.findFirst();
    const bank = { holder: 'Someone', account: '55555555555', accountAgain: '55555555555', ifsc: 'ICIC0000001' };
    await p.post('/partner/profile/bank', { ...bank, password: 'wrong' }).expect(400);
    await p.post('/partner/profile/bank', { ...bank, password: PASSWORD }).expect(201);
    const b = await db.partnerBankAccount.findFirst({ where: { status: 'PENDING' } });
    await w.fin2.post(`/staff/bank-accounts/${b.id}/decide`, { verified: true }).expect(200);
    const refused = await w.fin2.post(`/staff/payouts/${row.id}/approve`).expect(409);
    expect(refused.body.error).toMatch(/bank account/);
    await w.fin2.post(`/staff/payouts/${row.id}/cancel`, { reason: 'Bank changed' }).expect(200);
    expect((await payout(p)).status).toBe(409);
  });

  test("an employee's or another partner's bank account opens a case that stops payouts", async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    await invoiced(w);
    await staff('RECRUITER', { bankHash: lookupHash('bank', '77777777777') });
    await p.post('/partner/profile/bank', { holder: 'X', account: '77777777777', accountAgain: '77777777777', ifsc: 'ICIC0000001', password: PASSWORD }).expect(201);
    expect(await signals(p.partner.id)).toContain('STAFF_ACCOUNT');
    const r = await payout(p);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/fraud case/);
    const q = await partner('CR');
    await q.post('/partner/profile/bank', { holder: 'X', account: '77777777777', accountAgain: '77777777777', ifsc: 'ICIC0000001', password: PASSWORD }).expect(201);
    expect(await signals(q.partner.id)).toContain('SHARED_BANK');
  });

  test('a reviewer cannot clear a case about themselves', async () => {
    const p = await partner('FR');
    const c = await db.fraudCase.create({ data: { code: 'FC-1', partnerId: p.partner.id } });
    await db.user.update({ where: { id: w.fraud.user.id }, data: { phoneKey: p.partner.phoneKey } });
    await w.fraud.post(`/staff/fraud/${c.id}/decide`, { confirmed: false, decision: 'Nothing to see here' }).expect(403);
    await w.admin.post(`/staff/fraud/${c.id}/decide`, { confirmed: true, decision: 'Same phone as employee' }).expect(200);
    expect((await db.partner.findUnique({ where: { id: p.partner.id } })).status).toBe('SUSPENDED');
  });

  test('a commission rule needs a second person', async () => {
    await w.fin1.post('/staff/rules', { role: 'FR', basis: 'PERCENT_CTC', percent: 2.5, guaranteeDays: 60, effectiveFrom: daysAgo(0) }).expect(201);
    const r = await db.commissionRule.findFirst({ where: { status: 'DRAFT' } });
    expect(r.percentBp).toBe(250);
    await w.fin1.post(`/staff/rules/${r.id}/decide`, { approve: true }).expect(409);
    await w.fin2.post(`/staff/rules/${r.id}/decide`, { approve: true }).expect(200);
  });
});

describe('audit and reports', () => {
  test('a changed audit row is found, and the database refuses ordinary changes', async () => {
    await refer(w, await partner('CR')).expect(201);
    expect((await w.admin.post('/staff/audit/verify')).body.ok).toBe(true);
    await expect(db.auditLog.updateMany({ data: { detail: 'x' } })).rejects.toThrow(/add-only/);
    await db.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER "AuditLog_add_only"');
    const row = await db.auditLog.findFirst({ orderBy: { seq: 'asc' }, skip: 1 });
    await db.auditLog.update({ where: { seq: row.seq }, data: { detail: 'changed' } });
    await db.$executeRawUnsafe('ALTER TABLE "AuditLog" ENABLE TRIGGER "AuditLog_add_only"');
    expect((await w.admin.post('/staff/audit/verify')).body).toMatchObject({ ok: false, brokenAt: row.seq });
  });

  test('the database itself refuses one person doing two payout steps', async () => {
    const p = await partner('CR');
    const bank = await db.partnerBankAccount.findFirst({ where: { partnerId: p.partner.id } });
    await expect(db.payout.create({ data: { number: 'P1', partnerId: p.partner.id, bankAccountId: bank.id, gross: 100, gst: 0, tds: 10, net: 90, preparedById: 'a', approvedById: 'a', status: 'APPROVED' } })).rejects.toThrow(/three_people/);
  });

  test('every report opens, and a spreadsheet formula stays text', async () => {
    await refer(w, await partner('CR')).expect(201);
    await invoiced(w, { paid: false });
    for (const r of ['partners', 'client-dues', 'payouts', 'joinings']) await w.fin1.get(`/staff/reports/${r}`).expect(200);
    const csv = await w.fin1.get('/staff/reports/joinings?format=csv').expect(200);
    expect(csv.text).toContain('Bright Mills');
    await w.fin1.get('/staff/reports/constructor').expect(404);
    expect(toCsv([{ A: '=1+1' }])).toContain("'=1+1");
  });

  test('staff screens open', async () => {
    await refer(w, await partner('CR')).expect(201);
    const { app: a } = await invoiced(w);
    for (const p of ['dashboard', 'partners', 'clients', 'leads', 'jobs', 'applications', `applications/${a.id}/history`, 'disputes', 'fraud', 'rules', 'finance', 'audit', 'users']) await w.admin.get(`/staff/${p}`).expect(200);
    const file = await w.fin1.get(`/staff/files/${(await db.application.findFirst()).joiningProofId}`).expect(200);
    expect(file.body.equals(pdf)).toBe(true);
    await w.fin1.get(`/staff/files/${(await db.application.findFirst()).resumeId}`).expect(403);
  });
});
