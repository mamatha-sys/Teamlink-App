// Conduct rules R-01 to R-05, R-33 to R-38, and sections 5.5 and 10.4.
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { lookupHash } from '../src/lib/crypto.js';
import { addDays, addWorkingDays, today, ymd } from '../src/lib/dates.js';
import { ratesOn } from '../src/services/rates.js';
import { agreed, agreement, browser, daysAgo, db, entries, forge, invoice, job, joined, latest, owns, partner, PASSWORD, payRun, readyInJune, receive, refer, share, staff, travel, trusted, uniquePhone, world } from './helpers.js';

let w;
beforeEach(async () => { w = await world(); });
afterAll(() => db.$disconnect());

const inDays = (n) => ymd(addDays(today(), n));
const codes = async (partnerId) => (await db.fraudSignal.findMany({ where: { partnerId } })).map((s) => s.code);
const registration = (extra = {}) => ({ role: 'CR', name: 'Ravi Teja', dob: '1992-02-02', phone: uniquePhone(), email: `r${uniquePhone()}@mail.test`, password: 'long enough 1', terms: true, notRelated: true, ...extra });
const lead = (extra = {}) => ({ companyName: 'Sunrise Foods Pvt Ltd', domain: 'sunrisefoods.example', contactName: 'Meena', phone: uniquePhone(), gstin: '36ABCCS1234F1Z5', relationship: 'Worked with the owner', ...extra });
const status = async (p) => (await db.partner.findUnique({ where: { id: p.partner.id } })).status;
let n = 0;
const openCase = (p) => db.fraudCase.create({ data: { code: `FC-T${(n += 1)}`, partnerId: p.partner.id } });
async function heard(p) {
  await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: 'Rule R-01: two accounts use one phone. One payment is on hold.' }).expect(201);
  const notice = await db.partnerNotice.findFirst({ where: { partnerId: p.partner.id, repliedAt: null }, orderBy: { createdAt: 'desc' } });
  await p.post(`/partner/notices/${notice.id}/reply`, { reply: 'It is my brother' }).expect(200);
}
async function confirm(p, breach, extra = {}, by = w.fraud) {
  const c = await openCase(p);
  if (breach !== 'CANDIDATE_MONEY') await heard(p);
  const { body } = await by.post(`/staff/fraud/${c.id}/decide`, { confirmed: true, breach, decision: 'Checked the call notes', ...extra }).expect(200);
  return { ...c, step: body.step };
}

describe('people who work for a client (R-04)', () => {
  test('a declared employer blocks referring, introducing and owning that company', async () => {
    const b = browser();
    await b.post('/auth/partner/register', registration({ clientWork: 'Bright Mills, my wife is in HR\n\nOther Co' })).expect(201);
    const p = await db.partner.findFirst({ include: { connections: true } });
    expect(p.connections.map((c) => [c.companyName, c.detail])).toEqual([['Bright Mills', 'my wife is in HR'], ['Other Co', null]]);
    await db.partner.update({ where: { id: p.id }, data: { status: 'ACTIVE' } });
    expect((await refer(w, b).expect(409)).body.error).toMatch(/relatives/);
    expect(await codes(p.id)).toEqual(['CLIENT_PERSON']);

    const cap = await partner('CAP');
    await cap.post('/partner/connections', { companyName: 'Sunrise Foods', detail: 'I work there' }).expect(201);
    await cap.post('/partner/leads', lead()).expect(409);
    expect(await codes(cap.partner.id)).toEqual(['CLIENT_PERSON']);
    // Declared after the lead was sent: the founder cannot accept it.
    const late = await partner('CAP');
    await late.post('/partner/leads', lead()).expect(201);
    await late.post('/partner/connections', { companyName: 'Sunrise Foods', detail: 'My brother works there' }).expect(201);
    expect((await w.admin.post(`/staff/leads/${(await db.clientLead.findFirst()).id}/accept`, { note: 'New company' }).expect(409)).body.error).toMatch(/cannot earn/);
  });

  test("the client's contact person and its email domain are recognised without a declaration", async () => {
    const [byPhone, byMail] = [await partner('FR'), await partner('CR', { email: 'someone@brightmills.example' })];
    await share(w, byPhone);
    await db.client.update({ where: { id: w.client.id }, data: { phoneKey: byPhone.partner.phoneKey, domain: 'brightmills.example' } });
    await refer(w, byPhone).expect(409);
    await refer(w, byMail).expect(409);
  });

  test('a client partner linked to the client earns nothing on a joining', async () => {
    await agreement(w, { capPlan: 'FLAT', capFlatBp: 2000 });
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, daysAgo(300));
    await cap.post('/partner/connections', { companyName: 'Bright Mills Pvt Ltd', detail: 'My sister works there' }).expect(201);
    expect(await joined(w, cr)).toMatchObject({ capPartnerId: null, referralBp: 2000 });
  });

  test('a link found later holds the money on that client, until another person ends it', async () => {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    await w.fraud.post(`/staff/partners/${p.partner.id}/connections`, { clientId: w.client.id, detail: 'Wife is the HR head, says a caller' }).expect(201);
    expect(await codes(p.partner.id)).toEqual(['CLIENT_PERSON']);
    await travel('2026-06-05');
    await w.fin1.post('/staff/runs').expect(409);
    expect((await p.get('/partner/earnings').expect(200)).body.entries[0].reasons).toEqual(['REVIEW']);
    const c = await db.clientConnection.findFirst();
    await w.fraud.post(`/staff/connections/${c.id}/end`, { reason: 'It was another person' }).expect(409);
    await w.admin.post(`/staff/connections/${c.id}/end`, { reason: 'It was another person' }).expect(200);
    // Ended only from today: the joining in March stays on hold.
    await w.fin1.post('/staff/runs').expect(409);
  });
});

describe('joining rules', () => {
  test('someone who left TeamLink waits 12 months, even without a login here', async () => {
    const [phone, gone] = [uniquePhone(), uniquePhone()];
    await w.admin.post('/staff/employees', { name: 'Old Recruiter', phone, leftOn: daysAgo(300) }).expect(201);
    await w.admin.post('/staff/employees', { name: 'Older Recruiter', phone: gone, email: 'older@mail.test', leftOn: daysAgo(366) }).expect(201);
    await browser().post('/auth/partner/register', registration({ phone })).expect(403);
    await browser().post('/auth/partner/register', registration({ phone: gone })).expect(201);
    await w.recruiter.get('/staff/employees').expect(403);
  });

  test('the declaration is signed again every year before new work', async () => {
    const p = await partner('CR', { declaredAt: addDays(new Date(), -366) });
    expect((await refer(w, p).expect(409)).body.error).toMatch(/yearly declaration/);
    await browser().get(`/public/refer/${p.partner.referralCode}`).expect(404);
    const form = { notRelated: true, noMoney: true, listed: true, companies: 'Lotus Labs, my father', signedName: p.partner.name };
    await p.post('/partner/declaration', { ...form, signedName: 'Another Name' }).expect(400);
    await p.post('/partner/declaration', { ...form, noMoney: false }).expect(400);
    await p.post('/partner/declaration', form).expect(200);
    await refer(w, p).expect(201);
    expect((await p.get('/partner/conduct').expect(200)).body).toMatchObject({ declaration: { due: false }, connections: [{ companyName: 'Lotus Labs' }] });
  });
});

describe('the penalty ladder (10.4)', () => {
  test('the partner is heard first; then warning, forfeit with 90 days, removal', async () => {
    trusted();
    const p = await partner('CR');
    await travel('2026-03-02'); // signed-in browsers must not run past the real date
    const a = await joined(w, p);
    await receive(w, await invoice(w, a));
    const c = await openCase(p);
    const decide = (extra = {}) => w.fraud.post(`/staff/fraud/${c.id}/decide`, { confirmed: true, breach: 'ACCOUNTS', decision: 'Both accounts are his', ...extra });
    await w.fraud.post(`/staff/fraud/${c.id}/decide`, { confirmed: true, decision: 'Both accounts are his' }).expect(400);
    expect((await decide().expect(409)).body.error).toMatch(/Ask the partner first/);
    await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: 'Rule R-01: two accounts, one phone' }).expect(201);
    expect((await decide().expect(409)).body.error).toMatch(/to answer/);
    await travel(addDays(new Date(), 8));
    await decide({ forfeit: [a.id] }).expect(400);
    expect((await decide().expect(200)).body.step).toBe('WARNING');
    expect(await status(p)).toBe('ACTIVE');

    expect((await confirm(p, 'FALSE_CLAIM', { forfeit: [a.id] })).step).toBe('FORFEIT');
    expect(await db.partner.findUnique({ where: { id: p.partner.id } })).toMatchObject({ status: 'SUSPENDED', suspendedUntil: addDays(today(), 90) });
    expect((await entries()).map((e) => [e.type, e.amount])).toEqual([['EARNED', 1_999_200], ['FORFEIT', -1_999_200]]);
    await refer(w, p).expect(403);
    await p.get('/partner/earnings').expect(200);
    expect((await w.admin.post(`/staff/partners/${p.partner.id}/status`, { status: 'ACTIVE' }).expect(409)).body.error).toMatch(/appeal/);
    await travel(addDays(new Date(), 90));
    await p.get('/partner/home').expect(200);
    expect(await status(p)).toBe('ACTIVE');

    expect((await confirm(p, 'OTHER')).step).toBe('REMOVE');
    expect(await status(p)).toBe('REMOVED');
  });

  test('money from a candidate goes straight to removal, and the PAN, bank and device are blocked', async () => {
    trusted();
    const p = await partner('CR', { bank: '50100011112222' });
    await db.partner.update({ where: { id: p.partner.id }, data: { panHash: lookupHash('pan', 'ABCPK1234L') } });
    const { a, inv } = await readyInJune(w, p);
    const waiting = await agreed(w, p);
    expect((await confirm(p, 'CANDIDATE_MONEY')).step).toBe('REMOVE');
    expect((await entries({ applicationId: a.id })).map((e) => e.type)).toEqual(['EARNED', 'FORFEIT']);
    expect(await db.ownershipClaim.count({ where: { subjectId: waiting.candidateId, status: { in: ['PENDING', 'ACTIVE'] } } })).toBe(0);
    await p.post('/partner/profile/bank', {}).expect(401); // signed out everywhere
    await browser().get(`/public/verify/${p.partner.code}`).expect(404);
    expect(inv.total).toBeGreaterThan(0);

    // The same browser, then the same PAN and bank account.
    await p.post('/auth/partner/register', registration()).expect(403);
    await db.partner.update({ where: { id: p.partner.id }, data: { panHash: null } });
    await forge('PartnerBankAccount', () => db.partnerBankAccount.updateMany({ data: { accountHash: 'x' } }));
    const again = await partner('CR', { status: 'PENDING', bank: null });
    await again.put('/partner/profile/tax', { pan: 'ABCPK1234L' }).expect(409);
    await again.post('/partner/profile/bank', { holder: 'Test', account: '50100011112222', accountAgain: '50100011112222', ifsc: 'ICIC0000001', password: PASSWORD }).expect(409);
    expect(await codes(again.partner.id)).toEqual(['BLOCKED_BACK', 'BLOCKED_BACK']);
  });

  test('money already paid is taken back, and later client money earns nothing', async () => {
    trusted();
    const p = await partner('CR');
    await travel('2026-03-01');
    const a = await joined(w, p, { on: '2026-03-01' });
    const inv = await invoice(w, a);
    await travel('2026-03-16');
    await receive(w, inv, { part: 0.5, on: '2026-03-15' });
    await travel('2026-05-30');
    await w.recruiter.post(`/staff/applications/${a.id}/guarantee`, { note: 'HR confirmed by email' }).expect(200);
    await travel('2026-06-05');
    await payRun(w, '2026-06-10');
    await confirm(p, 'BRIBE', { forfeit: [a.id] });
    await receive(w, inv, { part: 0.5, on: '2026-06-09' });
    const rows = await entries();
    expect(rows.map((e) => e.type)).toEqual(['EARNED', 'FORFEIT']);
    expect(rows[0].amount + rows[1].amount).toBe(0);
    const p2 = (await w.fin1.get('/staff/finance').expect(200)).body.entries;
    expect(p2.map((e) => e.state).sort()).toEqual(['DEDUCT', 'PAID']);
  });

  test('one appeal, answered by a Super Admin who did not decide, puts everything back', async () => {
    trusted();
    const p = await partner('CR');
    const { inv } = await readyInJune(w, p, {});
    const a = await agreed(w, p);
    const c = await confirm(p, 'CANDIDATE_MONEY', {}, w.admin);
    await p.post('/auth/partner/login', { email: p.user.email, password: PASSWORD }).expect(200);
    const seen = (await p.get('/partner/conduct').expect(200)).body.decisions[0];
    expect(seen).toMatchObject({ step: 'REMOVE', reason: 'Checked the call notes', rule: expect.stringMatching(/R-05/) });
    await p.post(`/partner/decisions/${c.id}/appeal`, { appeal: 'The candidate named another person' }).expect(200);
    await p.post(`/partner/decisions/${c.id}/appeal`, { appeal: 'The candidate named another person' }).expect(404);
    expect((await p.get('/partner/conduct').expect(200)).body.decisions[0].answerBy.slice(0, 10)).toBe(ymd(addWorkingDays(today(), 15)));
    const answer = { overturn: true, answer: 'The candidate confirmed it was another person' };
    await w.admin.post(`/staff/fraud/${c.id}/appeal`, answer).expect(403);
    await w.fraud.post(`/staff/fraud/${c.id}/appeal`, answer).expect(403);
    await (await staff('SUPER_ADMIN')).post(`/staff/fraud/${c.id}/appeal`, answer).expect(200);
    expect(await status(p)).toBe('ACTIVE');
    expect(await db.blockedKey.count({ where: { liftedAt: null } })).toBe(0);
    expect(await db.ownershipClaim.findFirst({ where: { subjectId: a.candidateId } })).toMatchObject({ status: 'PENDING' });
    expect((await entries()).map((e) => e.type)).toEqual(['EARNED', 'FORFEIT', 'RESTORED']);
    await travel('2026-06-05');
    const [paid] = await payRun(w, '2026-06-10');
    expect(paid.gross).toBe(Math.round(inv.fee * 0.2));
  });

  test('only the doubtful joining is held, not the whole account', async () => {
    trusted();
    const p = await partner('CR');
    const { a } = await readyInJune(w, p);
    const second = await job(w);
    await travel('2026-03-01');
    const b = await joined(w, p, { on: '2026-03-01', jobId: second.id });
    await receive(w, await invoice(w, b), { on: '2026-03-01' });
    await travel('2026-06-05');
    await w.recruiter.post(`/staff/applications/${b.id}/guarantee`, { note: 'HR confirmed by email' }).expect(200);
    const c = await openCase(p);
    const s = await db.submission.findFirst({ where: { applicationId: b.id } });
    await db.fraudSignal.create({ data: { code: 'SAME_DEVICE_CONSENT', points: 35, partnerId: p.partner.id, submissionId: s.id, evidence: 'x', dedupeKey: 'x', caseId: c.id } });
    const { body } = await w.fin1.post('/staff/runs').expect(201);
    const lines = await db.payoutLine.findMany({ where: { payout: { runId: body.id } }, include: { entry: true } });
    expect(lines.map((l) => l.entry.applicationId)).toEqual([a.id]);
    // A case about the prepared joining stops the approval.
    await db.fraudSignal.create({ data: { code: 'SELF_REFERRAL', points: 35, partnerId: p.partner.id, submissionId: (await db.submission.findFirst({ where: { applicationId: a.id } })).id, evidence: 'y', dedupeKey: 'y', caseId: c.id } });
    expect((await w.admin.post(`/staff/runs/${body.id}/approve`).expect(409)).body.error).toMatch(/under review/);
  });
});

describe('disputes (R-36)', () => {
  test('dates are 7 days and 15 working days, and only the disputed share waits', async () => {
    expect(ymd(addWorkingDays(new Date('2026-12-24'), 15))).toBe('2027-01-11'); // three Sundays between
    await agreement(w, { capPlan: 'FLAT', capFlatBp: 2000 });
    const [cap, other, cr] = [await partner('CAP'), await partner('CAP'), await partner('CR')];
    await travel('2026-03-02');
    await owns(w, cap, daysAgo(300));
    await receive(w, await invoice(w, await joined(w, cr)));
    const l = await db.clientLead.create({ data: { code: 'LEAD-T', partnerId: other.partner.id, companyName: 'Bright Mills', nameKey: 'bright mills', contactName: 'A', phone: '1', phoneKey: '1', relationship: 'x', status: 'REJECTED', clientId: w.client.id, closedAt: new Date() } });
    await other.post('/partner/disputes', { leadId: l.id, reason: 'I introduced them two years ago' }).expect(201);
    await forge('Dispute', () => db.dispute.updateMany({ data: { createdAt: new Date() } })); // the database clock did not travel
    const [d] = (await other.get('/partner/disputes').expect(200)).body;
    expect(d.answerBy.slice(0, 10)).toBe(inDays(7));
    const lines = (await w.fin1.get('/staff/finance').expect(200)).body.entries;
    expect(lines.find((e) => e.kind === 'CAP').reasons).toContain('DISPUTE');
    expect(lines.find((e) => e.kind === 'REFERRAL').reasons).not.toContain('DISPUTE');
    await travel(addDays(new Date(), 8));
    expect((await w.fraud.get('/staff/disputes').expect(200)).body[0].late).toBe(true);
    expect((await w.fraud.get('/staff/dashboard').expect(200)).body.queues.lateDisputes).toBe(1);

    await db.dispute.deleteMany();
    await db.clientLead.update({ where: { id: l.id }, data: { closedAt: addDays(new Date(), -31) } });
    await other.post('/partner/disputes', { leadId: l.id, reason: 'I introduced them two years ago' }).expect(409);
  });
});

describe('rate changes (R-37, R-38)', () => {
  const change = (key, percent, days) => w.admin.post('/staff/rates', { key, percent, effectiveOn: inDays(days), reason: 'Market rates changed' });
  const approve = async (by) => by.post(`/staff/rates/${(await db.rateChange.findFirst({ where: { status: 'DRAFT' } })).id}/decide`, { approve: true });

  test('30 days for freelance recruiters, 60 for others, approved by a second person and shown to partners', async () => {
    const second = await staff('SUPER_ADMIN');
    const fr = await partner('FR');
    await share(w, fr);
    await travel('2026-03-02');
    await change('FR_SOURCING', 18, 29).expect(400);
    await change('CORPORATE', 42, 59).expect(400);
    await change('FR_SOURCING', 18, 30).expect(201);
    await approve(w.admin).then((r) => expect(r.status).toBe(409));
    expect((await fr.get('/partner/conduct').expect(200)).body.rates).toEqual([]);
    await approve(second).then((r) => expect(r.status).toBe(200));
    expect((await fr.get('/partner/conduct').expect(200)).body.rates).toMatchObject([{ oldBp: 2000, newBp: 1800, started: false }]);
    await refer(w, fr).expect(201);
    expect((await latest()).shareBp).toBe(2000);
    await travel(addDays(new Date(), 30));
    await refer(w, fr).expect(201);
    expect((await latest()).shareBp).toBe(1800);
    expect((await db.submission.findFirst({ orderBy: { code: 'asc' } })).shareBp).toBe(2000);
    expect((await fr.get('/partner/profile').expect(200)).body.shares.sourcing).toBe(1800);
  });

  test('an approval that comes too late for the notice is refused', async () => {
    const second = await staff('SUPER_ADMIN');
    await travel('2026-03-02');
    await change('CORPORATE', 42, 60).expect(201);
    await travel(addDays(new Date(), 1));
    expect((await approve(second)).status).toBe(409);
  });

  test('new client partner rates are for clients not signed yet', async () => {
    await db.rateChange.create({ data: { key: 'CAP_1_1', label: 'x', oldBp: 1000, newBp: 800, effectiveOn: new Date(daysAgo(150)), reason: 'Market', status: 'APPROVED', createdById: 'a', decidedById: 'b', decidedAt: new Date(daysAgo(220)) } });
    expect((await ratesOn(db)).CAP_1_1).toBe(800);
    await agreement(w, { capPlan: 'STEP', capLevel: 1 });
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    const claim = await owns(w, cap, daysAgo(200));
    expect(await joined(w, cr)).toMatchObject({ capBp: 1000 });
    await db.ownershipClaim.update({ where: { id: claim.id }, data: { clockStart: new Date(daysAgo(140)) } });
    expect(await joined(w, cr)).toMatchObject({ capBp: 800 });
  });

  test('a lower share on a running client starts 60 days after written notice', async () => {
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await travel('2026-03-02');
    await agreement(w, { capPlan: 'STEP', capLevel: 2, decidedAt: addDays(new Date(), -100) });
    await owns(w, cap, daysAgo(100));
    const next = await agreement(w, { signedOn: new Date(daysAgo(1)), capPlan: 'STEP', capLevel: 1, capDisclosure: true, capSignatory: 'Suresh Iyer, Director', status: 'DRAFT', decidedAt: null, decidedById: null });
    await db.client.update({ where: { id: w.client.id }, data: { kycAt: new Date(), registeredOn: new Date('2015-01-01') } });
    await w.admin.post(`/staff/agreements/${next.id}/decide`, { approve: true }).expect(200);
    expect((await cap.get('/partner/home').expect(200)).body.notices[0].text).toMatch(/level 2 to level 1/);
    expect(await joined(w, cr, { on: daysAgo(0) })).toMatchObject({ capBp: 1500 });
    await travel(addDays(new Date(), 61));
    expect(await joined(w, cr, { on: daysAgo(0) })).toMatchObject({ capBp: 1000 });
  });

  test('a share for one job and a TDS rate need a reason and a second Super Admin', async () => {
    const second = await staff('SUPER_ADMIN');
    const p = await partner('CR');
    await w.admin.post(`/staff/jobs/${w.job.id}/share`, { percent: 30, reason: 'Hard to fill' }).expect(200);
    expect((await db.requirement.findUnique({ where: { id: w.job.id } })).referralShareBp).toBe(null);
    expect((await approve(w.admin)).status).toBe(409);
    expect((await approve(second)).status).toBe(200);
    expect((await db.requirement.findUnique({ where: { id: w.job.id } })).referralShareBp).toBe(3000);
    await w.admin.post(`/staff/partners/${p.partner.id}/tds`, { percent: 5 }).expect(400);
    await w.admin.post(`/staff/partners/${p.partner.id}/tds`, { percent: 5, reason: 'Accountant confirmed' }).expect(200);
    expect((await approve(second)).status).toBe(200);
    expect((await db.partner.findUnique({ where: { id: p.partner.id } })).tdsBp).toBe(500);
  });
});

describe('problem reports (section 5.5)', () => {
  test('a report reaches the fraud reviewer, and the partner never learns who sent it', async () => {
    const p = await partner('CR');
    const { body } = await browser().post('/public/report', { kind: 'MONEY', about: `He said his ID is ${p.partner.code.toLowerCase()}`, text: 'He asked me for 5,000 before the interview', name: 'Lakshmi Devi', phone: '9812345678' }).expect(201);
    expect(body).toMatchObject({ code: 'RPT-0001', answerBy: expect.stringMatching(inDays(7)) });
    expect(await db.fraudCase.count()).toBe(0); // a report alone punishes nobody
    expect((await db.problemReport.findFirst()).contactEnc).not.toMatch(/Lakshmi/);
    const log = JSON.stringify(await db.auditLog.findMany({ where: { entity: 'ProblemReport' } }));
    expect(log).not.toMatch(/Lakshmi|98123|5,000|10\.1\./);

    await w.recruiter.get('/staff/problem-reports').expect(403);
    const [r] = (await w.fraud.get('/staff/problem-reports').expect(200)).body;
    expect(r).toMatchObject({ partner: { code: p.partner.code }, hasContact: true, late: false });
    expect(JSON.stringify(r)).not.toMatch(/Lakshmi/);
    expect((await w.fraud.post(`/staff/problem-reports/${r.id}/contact`).expect(200)).body.name).toBe('Lakshmi Devi');
    await w.fraud.post(`/staff/problem-reports/${r.id}/answer`, { answer: 'Called her, she has a screenshot', openCase: true }).expect(200);
    const c = await db.fraudCase.findFirst();
    expect(c.partnerId).toBe(p.partner.id);
    await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: 'lakshmi devi says you asked for money' }).expect(400);
    await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: 'The caller on 98123 45678 says you asked for money' }).expect(400);
    await w.fraud.post(`/staff/fraud/${c.id}/decide`, { confirmed: true, breach: 'CANDIDATE_MONEY', decision: 'Lakshmi Devi sent a screenshot' }).expect(400);
    await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: 'A candidate says you asked for money' }).expect(201);
    for (const x of ['home', 'conduct', 'disputes', 'profile']) expect(JSON.stringify((await p.get(`/partner/${x}`).expect(200)).body)).not.toMatch(/Lakshmi|RPT-|98123/);
  });

  test('a report without a name is accepted, and is late after 7 days', async () => {
    await travel('2026-03-02');
    await browser().post('/public/report', { kind: 'FAKE', about: 'Someone on WhatsApp', text: 'Fake offer letter with the logo' }).expect(201);
    await browser().post('/public/report', { kind: 'FAKE', about: 'x', text: '' }).expect(400);
    await travel(addDays(new Date(), 8));
    expect((await w.fraud.get('/staff/problem-reports').expect(200)).body[0]).toMatchObject({ late: true, hasContact: false, partner: null });
    expect((await w.fraud.get('/staff/dashboard').expect(200)).body.queues.reports).toBe(1);
  });
});

test('screens load, and a stranger gets nothing', async () => {
  const p = await partner('FR');
  const c = await openCase(p);
  for (const x of ['problem-reports', 'rates', 'employees', `partners/${p.partner.id}/connections`, `fraud/${c.id}/options`]) {
    await w.admin.get(`/staff/${x}`).expect(200);
    await p.get(`/staff/${x}`).expect(401);
  }
  await browser().get('/partner/conduct').expect(401);
});
