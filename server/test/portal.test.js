import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { codeAt, stepNow } from '../src/lib/totp.js';
import { toCsv } from '../src/lib/csv.js';
import {
  agreed, app, browser, checked, claimOf, confirmStay, consentLink, daysAgo, db, entries, invoice, job, joined, latest, owns, partner, PASSWORD, payRun, pdf, person, readyInJune, receive, refer, sendToBank, share, staff, travel, trusted, uniquePhone, world,
} from './helpers.js';
import request from 'supertest';

const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');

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
    await b.post('/auth/partner/login', { email: p.user.email, password: PASSWORD }).expect(401); // looks like a wrong password to a stranger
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

  test('a new partner starts only after photo, PAN check and an approved bank account', async () => {
    const b = browser();
    const form = { role: 'FR', name: 'Ravi Teja', dob: '1992-02-02', phone: uniquePhone(), email: 'ravi@mail.test', password: 'long enough 1', terms: true, notRelated: true };
    await b.post('/auth/partner/register', { ...form, notRelated: false }).expect(400);
    await b.post('/auth/partner/register', { ...form, dob: daysAgo(17 * 365) }).expect(400);
    await b.post('/auth/partner/register', form).expect(201);
    await b.get('/partner/jobs').expect(403);
    const { id } = await db.partner.findFirst();
    const start = (by = w.admin) => by.post(`/staff/partners/${id}/status`, { status: 'ACTIVE' });
    expect((await start().expect(409)).body.error).toBe('Still missing: photo, PAN, approved bank account.');
    await b.post('/partner/profile/photo', {}, png).expect(201);
    await b.put('/partner/profile/tax', { pan: 'ABCPK1234L' }).expect(200);
    await w.fin1.post(`/staff/partners/${id}/pan-check`, { nameOnPan: 'TEJA RAVI' }).expect(200);
    await b.post('/partner/profile/bank', { holder: 'Ravi Teja', account: '50100011112222', accountAgain: '50100011112222', ifsc: 'HDFC0001234', password: 'long enough 1' }).expect(201);
    const bank = await db.partnerBankAccount.findFirst();
    await w.admin.post(`/staff/bank-accounts/${bank.id}/check`, { nameAtBank: 'Ravi Teja' }).expect(200);
    await w.admin.post(`/staff/bank-accounts/${bank.id}/decide`, { approve: true, note: 'Called them' }).expect(409); // the same person twice
    await (await staff('SUPER_ADMIN')).post(`/staff/bank-accounts/${bank.id}/decide`, { approve: true, note: 'Called them' }).expect(200);
    await start(w.fin1).expect(403);
    await start().expect(200);
    await b.get('/partner/jobs').expect(200);
  });

  test('a login that is switched off is signed out at once', async () => {
    await w.recruiter.get('/staff/jobs').expect(200);
    await w.admin.post(`/staff/users/${w.recruiter.user.id}/status`, { status: 'DISABLED' }).expect(200);
    await w.recruiter.get('/staff/jobs').expect(401);
    expect(await db.session.count({ where: { userId: w.recruiter.user.id, revokedAt: null } })).toBe(0);
  });

  test('two partners on one device are flagged', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const shared = browser();
    for (const p of [a, b]) await shared.post('/auth/partner/login', { email: p.user.email, password: PASSWORD }).expect(200);
    expect(await signals(a.partner.id)).toEqual(['SHARED_DEVICE']);
    expect(await signals(b.partner.id)).toEqual(['SHARED_DEVICE']);
  });
});

describe('referrals and ownership', () => {
  test('a second partner is refused with a reason that does not name anyone', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    await agreed(w, a, who);
    const { body } = await refer(w, b, { ...who, phone: `+91 ${who.phone}`, email: 'other@mail.test' }).expect(409);
    expect(body.error).not.toMatch(/partner|CAN-/i);
    const { body: list } = await b.get('/partner/referrals').expect(200);
    expect(list).toMatchObject([{ status: 'Not credited', canDispute: true }]);
    expect(JSON.stringify(list)).not.toMatch(/owned|another|CAN-|Bright Mills/);
  });

  test('one person agreeing to several partners at the same moment has one owner', async () => {
    const partners = await Promise.all([1, 2, 3, 4].map(() => partner('CR')));
    const who = person();
    const links = [];
    for (const [i, p] of partners.entries()) {
      await refer(w, p, who).expect(201);
      if (i % 2 === 0) links.push(await consentLink(w, (await latest()).id));
    }
    await Promise.all(links.map((l) => browser().post(l, { agree: true }).expect(200)));
    expect(await db.ownershipClaim.count({ where: { subjectType: 'CANDIDATE' } })).toBe(1);
    expect(await db.application.count()).toBe(1);
  });

  test('a phone that differs by one digit is flagged', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    await agreed(w, a, person({ phone: '9876543210' }));
    await refer(w, b, person({ phone: '9876543211' })).expect(201);
    expect(await signals(b.partner.id)).toEqual(['LOOKALIKE']);
  });

  test('a freelance recruiter sees only shared jobs, and the client name only at the interview', async () => {
    const p = await partner('FR');
    await refer(w, p).expect(404);
    await share(w, p);
    const a = await agreed(w, p);
    const mine = async () => (await p.get('/partner/referrals').expect(200)).body[0].client;
    expect(await mine()).toBeNull();
    await w.recruiter.post(`/staff/claims/${(await claimOf(a)).id}/call`, { result: 'CONFIRMED', note: 'All fine' }).expect(200);
    await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to: 'SCREENING' }).expect(200);
    await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to: 'INTERVIEW' }).expect(400); // photo ID not checked
    await checked(w, a);
    await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to: 'INTERVIEW' }).expect(200);
    expect(await mine()).toBe('Bright Mills Pvt Ltd');
  });

  test('a renamed program is not accepted as a resume', async () => {
    const p = await partner('CR');
    await p.post('/partner/referrals', { jobId: w.job.id, ...person() }, Buffer.from('MZ not a pdf')).expect(400);
    expect(await db.submission.count()).toBe(0);
  });

  test("a partner never reaches another partner's records", async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    await agreed(w, b, who);
    await refer(w, a, who).expect(409);
    const theirs = await db.submission.findFirst({ where: { outcome: 'DUPLICATE' } });
    const stranger = await partner('CR');
    await stranger.post('/partner/disputes', { submissionId: theirs.id, reason: 'This person is mine, honestly' }).expect(404);
    expect((await stranger.get('/partner/referrals')).body).toEqual([]);
    expect((await stranger.get('/partner/earnings')).body.entries).toEqual([]);
  });

  test('a dispute moves the candidate; an appeal goes to someone else', async () => {
    const [a, b, c] = [await partner('CR'), await partner('CR'), await partner('CR')];
    const who = person();
    await agreed(w, a, who);
    for (const p of [b, c]) {
      await refer(w, p, who).expect(409);
      await p.post('/partner/disputes', { submissionId: (await latest()).id, reason: 'I spoke to this person first' }).expect(201);
    }
    const [d1, d2] = await db.dispute.findMany({ orderBy: { code: 'asc' } });
    await w.recruiter.post(`/staff/disputes/${d1.id}/resolve`, { uphold: true, resolution: 'Call records agree' }).expect(403);
    await w.fraud.post(`/staff/disputes/${d1.id}/resolve`, { uphold: true, resolution: 'Call records agree' }).expect(200);
    expect((await db.application.findFirst()).partnerId).toBe(b.partner.id);
    await w.admin.post(`/staff/disputes/${d2.id}/resolve`, { uphold: false, resolution: 'No call record' }).expect(200);
    await c.post(`/partner/disputes/${d2.id}/appeal`, { appeal: 'Here are the call records' }).expect(200);
    await w.admin.post(`/staff/disputes/${d2.id}/resolve`, { uphold: false, resolution: 'Same answer again' }).expect(403);
    await (await staff('SUPER_ADMIN')).post(`/staff/disputes/${d2.id}/resolve`, { uphold: false, resolution: 'Records are too late' }).expect(200);
    await c.post(`/partner/disputes/${d2.id}/appeal`, { appeal: 'And once more please' }).expect(404);
  });

  test('ownership ends when nothing moves for 30 days', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    await agreed(w, a, who);
    const other = await job(w);
    await refer(w, b, who, other.id).expect(409);
    await db.$executeRaw`UPDATE "Application" SET "updatedAt" = now() - interval '31 days'`;
    await refer(w, b, who, other.id).expect(201);
  });

  test('the referral page works without a login, only for an active referrer', async () => {
    const p = await partner('CR');
    const { body } = await browser().get(`/public/refer/${p.partner.referralCode}`).expect(200);
    expect(JSON.stringify(body)).not.toMatch(/Bright Mills|estimate/);
    await browser().post(`/public/refer/${p.partner.referralCode}`, { jobId: w.job.id, ...person(), consent: true }).expect(201);
    expect((await latest()).partnerId).toBe(p.partner.id);
    expect((await browser().get(`/public/verify/${p.partner.code}`)).status).toBe(200);
    await db.partner.update({ where: { id: p.partner.id }, data: { status: 'SUSPENDED' } });
    await browser().get(`/public/refer/${p.partner.referralCode}`).expect(404);
  });
});

describe('consent', () => {
  test('nothing moves without the call, and a refusal opens a case', async () => {
    const p = await partner('CR');
    const a = await agreed(w, p);
    await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to: 'SCREENING' }).expect(409);
    await refer(w, p).expect(201);
    const link = await consentLink(w, (await latest()).id);
    await browser().post(link, { agree: false }).expect(200);
    await browser().post(link, { agree: true }).expect(409);
    expect((await latest()).outcome).toBe('REFUSED');
    expect(await openCase(p.partner.id)).toBeTruthy();
  });

  test('a new link cancels the old one, a third is refused, and a guess finds nothing', async () => {
    await refer(w, await partner('CR')).expect(201);
    const { id } = await latest();
    const old = await consentLink(w, id);
    await consentLink(w, id);
    await browser().get(old).expect(404);
    await w.recruiter.post(`/staff/submissions/${id}/consent-link`).expect(409);
    await browser().get('/public/consent/guess').expect(404);
  });

  test("consent answered from the partner's own network is flagged, and withdrawing freezes the application", async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const link = await consentLink(w, (await latest()).id);
    await browser(p.ip).post(link, { agree: true }).expect(200);
    expect(await signals(p.partner.id)).toEqual(['SAME_NETWORK_CONSENT']);
    await browser().post(link, { agree: false }).expect(200);
    expect((await latest()).application.frozen).toBe(true);
  });
});

describe('clients', () => {
  const lead = (extra = {}) => ({ companyName: 'Sunrise Foods Pvt Ltd', domain: 'sunrise.example', contactName: 'Meena', phone: uniquePhone(), gstin: '36ABCCS1234F1Z5', relationship: 'Old colleague', ...extra });

  test('an accepted lead protects the partner until the client signs, then it runs from signing', async () => {
    const [a, b] = [await partner('CAP'), await partner('CAP')];
    await a.post('/partner/leads', lead()).expect(201);
    await b.post('/partner/leads', lead({ companyName: 'SUNRISE FOODS LIMITED' })).expect(201);
    const [l1, l2] = await db.clientLead.findMany({ orderBy: { code: 'asc' } });
    await w.recruiter.post(`/staff/leads/${l1.id}/accept`, { note: 'Not in TeamLink' }).expect(403);
    await w.admin.post(`/staff/leads/${l1.id}/accept`, { note: 'Not in TeamLink' }).expect(200);
    const { body } = await w.admin.get('/staff/leads').expect(200);
    expect(body.find((l) => l.id === l2.id).matches).toHaveLength(1);
    const client = await db.client.findFirst({ where: { pan: 'ABCCS1234F' } });
    await w.admin.post(`/staff/leads/${l2.id}/accept`, { note: 'x y z' }).expect(409);
    await w.admin.post(`/staff/leads/${l2.id}/accept`, { note: 'x y z', clientId: client.id }).expect(409);

    const terms = { signedOn: daysAgo(2), feePercent: 10, replacementDays: 60, paymentDays: 30, referralSharePercent: 20, capPlan: 'STEP', capLevel: 1 };
    await w.recruiter.post(`/staff/clients/${client.id}/agreements`, terms, pdf).expect(400); // the client has not signed the disclosure
    await w.recruiter.post(`/staff/clients/${client.id}/agreements`, { ...terms, capDisclosure: true, capSignatory: 'Suresh Iyer, Director' }, pdf).expect(201);
    const draft = await db.clientAgreement.findFirst({ where: { status: 'DRAFT' } });
    await w.recruiter.post(`/staff/clients/${client.id}/kyc`, { gstin: '36ABCCS1234F1Z5', cin: 'U15400TG2015PTC100001', directors: '01234567', registeredOn: '2015-06-10', note: 'Visited the office' }).expect(200);
    await w.admin.post(`/staff/agreements/${draft.id}/decide`, { approve: true }).expect(200);
    expect((await db.clientLead.findUnique({ where: { id: l1.id } })).status).toBe('SIGNED');
    expect((await db.ownershipClaim.findFirst()).clockStart.toISOString().slice(0, 10)).toBe(daysAgo(2));
  });

  test('a possible duplicate client needs a second look', async () => {
    const r = await w.recruiter.post('/staff/clients', { name: 'Bright Mills Limited' }).expect(409);
    expect(r.body.needsConfirm).toBe(true);
    await w.recruiter.post('/staff/clients', { name: 'Bright Mills Limited', confirmNew: true }).expect(201);
    await w.recruiter.post('/staff/clients', { name: 'Other', pan: 'AABCB1234M', confirmNew: true }).expect(409);
  });

  test('notice needs two quarters without follow-up', async () => {
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, daysAgo(400));
    await w.admin.post(`/staff/clients/${w.client.id}/notice`).expect(409);
    await invoice(w, await joined(w, cr, { on: daysAgo(200) }));
    await invoice(w, await joined(w, cr, { on: daysAgo(290) }));
    await db.$executeRaw`ALTER TABLE "ClientInvoice" DISABLE TRIGGER USER`;
    const [i1, i2] = await db.clientInvoice.findMany();
    const quarter = (back) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3 - back * 3, 10)); };
    await db.clientInvoice.update({ where: { id: i1.id }, data: { dueOn: quarter(1) } });
    await db.clientInvoice.update({ where: { id: i2.id }, data: { dueOn: quarter(2) } });
    await db.$executeRaw`ALTER TABLE "ClientInvoice" ENABLE TRIGGER USER`;
    await w.admin.post(`/staff/clients/${w.client.id}/notice`).expect(200);
    const { body } = await cap.get('/partner/home').expect(200);
    await cap.post(`/partner/notices/${body.notices[0].id}/reply`, { reply: 'I will call them today' }).expect(200);
  });
});

describe('commission and payments', () => {
  test('recording, matching, preparing, approving and paying take the right people', async () => {
    trusted();
    const p = await partner('CR', { gstRegistered: true });
    await travel('2026-03-01');
    const a = await joined(w, p, { on: '2026-03-01' });
    const inv = await invoice(w, a);
    const payment = await receive(w, inv, { on: '2026-03-01', match: false });
    expect(await entries()).toEqual([]); // money counts only when found on the bank statement
    await w.fin2.post(`/staff/payments/${payment}/match`).expect(403);
    await w.admin.post(`/staff/payments/${payment}/match`).expect(200);
    await w.admin.post(`/staff/payments/${payment}/match`).expect(409);
    await travel('2026-06-05');
    await w.fin1.post('/staff/runs').expect(409); // the client has not confirmed
    await confirmStay(w, a);
    const { body: run } = await w.fin1.post('/staff/runs').expect(201);
    const row = await db.payout.findFirst();
    expect(row).toMatchObject({ gross: 1_999_200, gst: 359_856, tds: 39_984, net: 2_319_072 });
    const paid = { paidOn: '2026-06-10', reference: 'NEFT0001' };
    await w.fin1.post(`/staff/payouts/${row.id}/pay`, paid).expect(409); // not approved
    await w.admin.post(`/staff/runs/${run.id}/approve`).expect(200);
    await travel('2026-06-10');
    await w.admin.post(`/staff/payouts/${row.id}/pay`, paid).expect(409); // approved it
    await w.fin1.post(`/staff/payouts/${row.id}/pay`, paid).expect(409); // the bank file is not confirmed
    await sendToBank(w, run.id);
    await w.fin1.post(`/staff/payouts/${row.id}/pay`, paid).expect(200);
    await w.fin1.post(`/staff/payouts/${row.id}/pay`, paid).expect(409);
    await w.fin1.post('/staff/runs').expect(409); // never twice
    expect((await db.payoutRun.findFirst()).status).toBe('PAID');
  });

  test('a new partner waits 30 more days after the replacement period', async () => {
    const p = await partner('CR');
    await readyInJune(w, p);
    await travel('2026-06-05');
    expect((await p.get('/partner/earnings')).body.entries).toMatchObject([{ state: 'WAITING', reasons: ['HOLD'], payDay: '2026-07-10T00:00:00.000Z' }]);
    await w.fin1.post('/staff/runs').expect(409);
    await travel('2026-07-05');
    await w.fin1.post('/staff/runs').expect(201);
  });

  test('a button pressed several times makes one invoice and one commission', async () => {
    const p = await partner('CR');
    const a = await joined(w, p);
    const codes = (await Promise.all([1, 2, 3].map(() => w.fin1.post(`/staff/applications/${a.id}/invoice`, { invoiceDate: daysAgo(100) })))).map((r) => r.status);
    expect(codes.sort()).toEqual([201, 409, 409]);
    const payment = await receive(w, await db.clientInvoice.findFirst(), { match: false });
    await Promise.all([1, 2, 3].map(() => w.admin.post(`/staff/payments/${payment}/match`)));
    expect(await entries()).toHaveLength(1);
  });

  test('leaving inside the replacement period cancels everything; the free replacement earns instead', async () => {
    trusted();
    const [p, q] = [await partner('CR'), await partner('CR')];
    const { a } = await readyInJune(w, p);
    await travel('2026-06-05');
    await w.fin1.post('/staff/runs').expect(201);
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: '2026-05-20', note: 'Found out late' }).expect(200);
    expect((await db.payout.findFirst()).status).toBe('CANCELLED');
    expect((await db.payoutRun.findFirst()).status).toBe('CANCELLED');
    expect((await p.get('/partner/earnings')).body.entries.map((e) => e.state)).toEqual(['CANCELLED', 'CANCELLED']);
    const r = await joined(w, q, { on: '2026-06-05', replacementFor: a.id });
    await w.fin1.post(`/staff/applications/${r.id}/invoice`, { invoiceDate: '2026-06-05' }).expect(409);
    expect(await entries({ applicationId: r.id })).toMatchObject([{ partnerId: q.partner.id, amount: 1_999_200 }]);
  });

  test('a fraud case stops the payment, and a reviewer cannot clear a case about themselves', async () => {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    const c = await db.fraudCase.create({ data: { code: 'FC-1', partnerId: p.partner.id } });
    await travel('2026-06-05');
    expect((await w.fin1.post('/staff/runs').expect(409)).body.error).toMatch(/fraud case/);
    await db.user.update({ where: { id: w.fraud.user.id }, data: { phoneKey: p.partner.phoneKey } });
    await w.fraud.post(`/staff/fraud/${c.id}/decide`, { confirmed: false, decision: 'Nothing to see here' }).expect(403);
    await w.admin.post(`/staff/fraud/${c.id}/decide`, { confirmed: true, breach: 'CANDIDATE_MONEY', decision: 'The candidate paid them 5,000' }).expect(200);
    expect((await db.partner.findUnique({ where: { id: p.partner.id } })).status).toBe('REMOVED');
  });

  test('one person is rewarded once in 12 months', async () => {
    const p = await partner('CR');
    const who = person();
    const a = await joined(w, p, { on: daysAgo(200), who });
    await receive(w, await invoice(w, a));
    const b = await joined(w, p, { on: daysAgo(5), who, jobId: (await job(w)).id });
    expect(b).toMatchObject({ referralBp: 0 });
    expect(b.noReferralReason).toMatch(/12 months/);
  });

  test('the sixth joining in 90 days earns a recruiter 25%', async () => {
    const p = await partner('FR');
    await share(w, p);
    for (let i = 0; i < 5; i += 1) await db.application.create({ data: { code: `X${i}`, candidate: { create: { code: `C${i}`, name: 'x', nameKey: 'x', dob: new Date('1990-01-01'), phone: `${i}`, phoneKey: `${i}`, email: `${i}`, emailKey: `${i}` } }, requirement: { connect: { id: w.job.id } }, partner: { connect: { id: p.partner.id } }, agreement: { connect: { id: (await db.clientAgreement.findFirst()).id } }, replacementDays: 90, stage: 'JOINED', joiningDate: new Date(daysAgo(20)) } });
    expect(await joined(w, p, { on: daysAgo(1) })).toMatchObject({ referralBp: 2500 });
  });
});

describe('what the database itself refuses', () => {
  test('one person doing both steps, more than the rate, and changes to the ledger', async () => {
    await expect(db.payoutRun.create({ data: { number: 'R1', runOn: new Date(), cutoff: new Date(), preparedById: 'a', approvedById: 'a' } })).rejects.toThrow(/two_people/);
    const p = await partner('CR');
    const a = await joined(w, p);
    await receive(w, await invoice(w, a));
    const [e] = await entries();
    const { id, ...copy } = e;
    await expect(db.commissionEntry.create({ data: { ...copy, amount: e.amount * 2, idempotencyKey: 'again' } })).rejects.toThrow(/rate/);
    await expect(db.commissionEntry.update({ where: { id }, data: { amount: 1 } })).rejects.toThrow(/add-only/);
    await expect(db.commissionEntry.delete({ where: { id } })).rejects.toThrow(/add-only/);
    await expect(db.ownershipClaim.create({ data: { subjectType: 'CANDIDATE', subjectId: a.candidateId, partnerId: p.partner.id, endsAt: new Date() } })).rejects.toThrow();
  });

  test('a changed audit row is found, and ordinary changes are refused', async () => {
    await refer(w, await partner('CR')).expect(201);
    expect((await w.admin.post('/staff/audit/verify')).body.ok).toBe(true);
    await expect(db.auditLog.updateMany({ data: { detail: 'x' } })).rejects.toThrow(/add-only/);
    await db.$executeRawUnsafe('ALTER TABLE "AuditLog" DISABLE TRIGGER "AuditLog_add_only"');
    const row = await db.auditLog.findFirst({ orderBy: { seq: 'asc' }, skip: 1 });
    await db.auditLog.update({ where: { seq: row.seq }, data: { detail: 'changed' } });
    await db.$executeRawUnsafe('ALTER TABLE "AuditLog" ENABLE TRIGGER "AuditLog_add_only"');
    expect((await w.admin.post('/staff/audit/verify')).body).toMatchObject({ ok: false, brokenAt: row.seq });
  });
});

describe('screens and reports', () => {
  test('every staff and partner screen opens', async () => {
    trusted();
    const [cap, p] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, '2026-01-01');
    const { a } = await readyInJune(w, p);
    await travel('2026-06-05');
    await payRun(w, '2026-06-10');
    for (const x of ['dashboard', 'partners', 'clients', 'leads', 'jobs', 'submissions', 'applications', `applications/${a.id}/history`, 'disputes', 'fraud', 'finance', 'audit', 'users']) await w.admin.get(`/staff/${x}`).expect(200);
    for (const x of ['home', 'profile', 'jobs', 'referrals', 'disputes', 'earnings']) await p.get(`/partner/${x}`).expect(200);
    for (const x of ['leads', 'invoices']) await cap.get(`/partner/${x}`).expect(200);
    const file = await w.fin1.get(`/staff/files/${a.joiningProofId}`).expect(200);
    expect(file.body.equals(pdf)).toBe(true);
    await w.fin1.get(`/staff/files/${a.resumeId}`).expect(403);
    for (const r of ['partners', 'client-dues', 'payouts', 'joinings']) await w.fin1.get(`/staff/reports/${r}`).expect(200);
    const csv = await w.fin1.get('/staff/reports/joinings?format=csv').expect(200);
    expect(csv.text).toContain('Bright Mills');
    await w.fin1.get('/staff/reports/constructor').expect(404);
    expect(toCsv([{ A: '=1+1' }])).toContain("'=1+1");
  });
});
