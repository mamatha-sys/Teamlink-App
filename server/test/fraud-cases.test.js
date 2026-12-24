// The 29 fraud tests of "TeamLink Referral Portal V2", sections 15.1 and 11.9.
// The portal must not open to outside partners until all of them pass.
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { encrypt } from '../src/lib/crypto.js';
import {
  agreed, agreement, browser, claimOf, confirmStay, consentLink, consent, daysAgo, db, entries, invoice, joined, latest, owns, partner, PASSWORD, payRun, pdf, person, readyInJune, receive, refer, selected, share, staff, travel, trusted, uniquePhone, world,
} from './helpers.js';

let w;
beforeEach(async () => { w = await world(); });
afterAll(() => db.$disconnect());

const signals = async (partnerId) => (await db.fraudSignal.findMany({ where: { partnerId } })).map((s) => s.code);
const account = (number, holder = 'Test') => ({ holder, account: number, accountAgain: number, ifsc: 'ICIC0000001', password: PASSWORD });
const registration = (extra = {}) => ({ role: 'CR', name: 'Ravi Teja', dob: '1992-02-02', phone: uniquePhone(), email: `ravi${uniquePhone()}@mail.test`, password: 'long enough 1', terms: true, notRelated: true, ...extra });
const lead = (extra = {}) => ({ companyName: 'Sunrise Foods Pvt Ltd', domain: 'sunrisefoods.example', contactName: 'Meena', phone: uniquePhone(), gstin: '36ABCCS1234F1Z5', relationship: 'Worked with the owner for five years', ...extra });
const freelancer = async (jobId) => {
  const p = await partner('FR');
  await share(w, p, jobId);
  return p;
};

describe('who may join', () => {
  test('F-01 a second partner with the same PAN is refused', async () => {
    const [a, b] = [browser(), browser()];
    await a.post('/auth/partner/register', registration()).expect(201);
    await b.post('/auth/partner/register', registration()).expect(201);
    await a.put('/partner/profile/tax', { pan: 'ABCPK1234L' }).expect(200);
    await b.put('/partner/profile/tax', { pan: 'abcpk1234l' }).expect(409);
  });

  test('F-02 a second partner with the same bank account is refused, and staff see an alert', async () => {
    const [a, b] = [await partner('CR', { bank: '50100011112222' }), await partner('CR', { bank: null })];
    await b.post('/partner/profile/bank', account('50100011112222')).expect(409);
    expect(await db.partnerBankAccount.count({ where: { partnerId: b.partner.id } })).toBe(0);
    expect(await signals(b.partner.id)).toEqual(['SHARED_BANK']);
    expect(await signals(a.partner.id)).toEqual(['SHARED_BANK']);
  });

  test('F-03 a different name on the PAN or the bank account fails verification', async () => {
    const p = await partner('CR', { status: 'PENDING', bank: null });
    await w.fin1.post(`/staff/partners/${p.partner.id}/pan-check`, { nameOnPan: 'Someone Else' }).expect(409);
    await p.post('/partner/profile/bank', account('50100099998888')).expect(201);
    const b = await db.partnerBankAccount.findFirst({ where: { partnerId: p.partner.id } });
    const { body } = await w.fin1.post(`/staff/bank-accounts/${b.id}/check`, { nameAtBank: 'Someone Else' }).expect(200);
    expect(body.matched).toBe(false);
    await w.admin.post(`/staff/bank-accounts/${b.id}/decide`, { approve: true, note: 'Looks fine' }).expect(409);
    await w.admin.post(`/staff/partners/${p.partner.id}/status`, { status: 'ACTIVE' }).expect(409);
  });

  test('F-04 registering with the phone of an employee or their relative is blocked, and staff see an alert', async () => {
    const phone = uniquePhone();
    const s = await staff('RECRUITER', { phoneKey: phone });
    await browser().post('/auth/partner/register', registration({ phone })).expect(403);
    const theirs = uniquePhone();
    await w.admin.post(`/staff/users/${s.user.id}/relatives`, { name: 'Sita', relation: 'Wife', phone: theirs }).expect(201);
    await browser().post('/auth/partner/register', registration({ phone: `+91 ${theirs}` })).expect(403);
    expect(await db.partner.count()).toBe(0);
    expect(await signals(null)).toEqual(['STAFF_CONTACT', 'STAFF_CONTACT']);
    expect((await w.admin.get('/staff/dashboard').expect(200)).body.signals).toHaveLength(2);
  });
});

describe('client leads', () => {
  test('F-05 a sixth open company is refused', async () => {
    const p = await partner('CAP');
    for (let i = 0; i < 5; i += 1) await p.post('/partner/leads', lead({ companyName: `Company ${i}`, domain: `c${i}.example`, gstin: `36ABCCS123${i}F1Z5` })).expect(201);
    await p.post('/partner/leads', lead({ companyName: 'Company 6', domain: 'c6.example', gstin: '36ABCCS1239F1Z5' })).expect(409);
  });

  test("F-06 an existing client with another state's GSTIN is found by its PAN", async () => {
    await db.client.update({ where: { id: w.client.id }, data: { lastContactOn: new Date(daysAgo(200)) } });
    const p = await partner('CAP');
    const { body } = await p.post('/partner/leads', lead({ companyName: 'Totally New Name', gstin: '29AABCB1234M1Z9' })).expect(409);
    expect(body.error).toMatch(/already working/);
  });

  test('F-07 the same partner cannot send an ended lead again on day 91', async () => {
    const p = await partner('CAP');
    await travel('2026-01-01');
    await p.post('/partner/leads', lead()).expect(201);
    const l = await db.clientLead.findFirst();
    await w.admin.post(`/staff/leads/${l.id}/accept`, { note: 'Not in TeamLink' }).expect(200);
    await w.recruiter.post(`/staff/leads/${l.id}/progress`, { meetingOn: '2026-01-01' }).expect(200);
    await travel('2026-04-02');
    const { body } = await p.post('/partner/leads', lead()).expect(409);
    expect(body.error).toMatch(/send it again after 2026-09-/);
    expect((await p.get('/partner/leads').expect(200)).body[0].status).toBe('EXPIRED');
    await travel('2026-10-05');
    await p.post('/partner/leads', lead()).expect(201);
  });
});

describe("the client partner's rate", () => {
  beforeEach(async () => { await agreement(w, { capPlan: 'STEP', capLevel: 1 }); });

  test('F-08 sent in year 1, joined in year 2: the year 2 rate applies', async () => {
    await travel('2025-12-20');
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, '2025-01-10');
    await refer(w, cr).expect(201);
    await consent(w, (await latest()).id);
    const a = (await latest()).application;
    await selected(w, a);
    await travel('2026-01-20');
    await w.recruiter.post(`/staff/applications/${a.id}/join`, { joiningDate: '2026-01-20', offeredCtc: 1_200_000 }, pdf).expect(200);
    expect(await db.application.findUnique({ where: { id: a.id } })).toMatchObject({ capPartnerId: cap.partner.id, capYear: 2, capBp: 500 });
  });

  test('F-09 a joining in month 37 pays an active partner 2.5%', async () => {
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, '2023-05-15');
    await travel('2026-05-20');
    expect(await joined(w, cr, { on: '2026-05-20' })).toMatchObject({ capYear: 4, capBp: 250 });
  });

  test('F-23 after a notice, 30 days and no follow-up, the partner earns nothing on that client', async () => {
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, '2023-01-15', { noticeOn: new Date('2026-03-20') });
    await travel('2026-05-01');
    const a = await joined(w, cr, { on: '2026-05-01' });
    expect(a).toMatchObject({ capBp: 0, capLateBp: 0 });
    await receive(w, await invoice(w, a), { on: '2026-05-01' });
    expect((await entries()).map((e) => e.kind)).toEqual(['REFERRAL']);
  });

  test('F-24 a client partner cannot record money, only what the client said', async () => {
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, daysAgo(200));
    const inv = await invoice(w, await joined(w, cr));
    const { body } = await cap.post(`/partner/invoices/${inv.id}/follow-ups`, { how: 'VISIT', outcome: 'Took 20,000 in cash from accounts', amount: 20_000 }).expect(400);
    expect(body.error).toMatch(/bank statement/);
    await cap.post(`/staff/invoices/${inv.id}/payments`, { received: 20_000, receivedOn: daysAgo(0), reference: 'CASH1' }).expect(401);
    expect(await db.clientPayment.count()).toBe(0);
    await cap.post(`/partner/invoices/${inv.id}/follow-ups`, { how: 'CALL', outcome: 'Accounts will pay on Friday' }).expect(201);
  });
});

describe('sending candidates', () => {
  test("F-10 a candidate with the partner's own phone is blocked", async () => {
    const p = await partner('CR');
    await refer(w, p, person({ phone: p.partner.phone })).expect(409);
    expect(await db.submission.findFirst()).toMatchObject({ outcome: 'BLOCKED' });
    expect(await signals(p.partner.id)).toEqual(['SELF_REFERRAL']);
  });

  test('F-11 a candidate who agreed but says on the call "I do not know them" cancels ownership', async () => {
    const p = await partner('CR');
    const a = await agreed(w, p);
    const claim = await claimOf(a);
    await w.recruiter.post(`/staff/claims/${claim.id}/call`, { result: 'UNKNOWN', note: 'Never heard of this person' }).expect(200);
    expect((await claimOf(a)).status).toBe('REVOKED');
    expect((await db.application.findUnique({ where: { id: a.id } })).stage).toBe('REJECTED');
    expect((await p.get('/partner/home').expect(200)).body.notices[0].text).toMatch(/Warning/);
  });

  test('F-12 the first candidate consent wins, not the first upload', async () => {
    const [r1, r2] = [await partner('CR'), await partner('CR')];
    const who = person();
    await refer(w, r1, who).expect(201);
    const s1 = await latest();
    await refer(w, r2, who).expect(201);
    const s2 = await latest();
    const [link1, link2] = [await consentLink(w, s1.id), await consentLink(w, s2.id)];
    await browser().post(link2, { agree: true }).expect(200);
    await browser().post(link1, { agree: true }).expect(200);
    expect(await db.application.findMany()).toMatchObject([{ partnerId: r2.partner.id }]);
    expect(await db.ownershipClaim.findMany()).toMatchObject([{ partnerId: r2.partner.id }]);
    expect((await db.submission.findUnique({ where: { id: s1.id } })).outcome).toBe('DUPLICATE');
  });

  test('F-13 an answer after 72 hours does not count and locks nobody', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const link = await consentLink(w, (await latest()).id);
    await travel(new Date(Date.now() + 73 * 3_600_000));
    await browser().post(link, { agree: true }).expect(404);
    expect(await db.ownershipClaim.count()).toBe(0);
    expect(await db.application.count()).toBe(0);
  });

  test('F-14 the same name and date of birth with another phone goes to a person to check', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    await agreed(w, a, who);
    await refer(w, b, { ...who, phone: uniquePhone(), email: 'another@mail.test' }).expect(201);
    const s = await latest();
    expect(s.outcome).toBe('REVIEW');
    await w.recruiter.post(`/staff/submissions/${s.id}/consent-link`).expect(409);
    await w.recruiter.post(`/staff/submissions/${s.id}/review`, { samePerson: true, note: 'Same person, second SIM' }).expect(200);
    expect((await latest()).outcome).toBe('DUPLICATE');
  });

  test('F-15 someone staff spoke to three days ago is blocked, and staff see an alert', async () => {
    const who = person();
    await w.recruiter.post('/staff/internal-contacts', { rows: `phone,email,last contact\n${who.phone},,${daysAgo(3)}\n` }).expect(200);
    const p = await freelancer();
    const { body } = await refer(w, p, who).expect(409);
    expect(body.error).toMatch(/already in touch/);
    expect(await signals(p.partner.id)).toEqual(['ALREADY_KNOWN']);
  });

  test('F-16 a sixth candidate for one job is refused', async () => {
    const p = await freelancer();
    for (let i = 0; i < 5; i += 1) await refer(w, p).expect(201);
    await refer(w, p).expect(409);
    expect(await db.submission.count()).toBe(5);
  });

  test('F-25 the job card shows the amount and the wait, and nothing is sent without accepting them', async () => {
    const p = await partner('CR');
    const { body } = await p.get('/partner/jobs').expect(200);
    expect(body).toMatchObject([{ estimate: 1_990_000, replacementDays: 90 }]);
    expect(JSON.stringify(body)).not.toMatch(/Bright Mills|833|feeBp/);
    await refer(w, p, person({ accept: '' })).expect(400);
    expect(await db.submission.count()).toBe(0);
  });

  test('F-26 a later change of the share touches new referrals only', async () => {
    const p = await partner('CR');
    const old = await agreed(w, p);
    await agreement(w, { referralShareBp: 1500 });
    await refer(w, p).expect(201);
    expect((await latest()).shareBp).toBe(1500);
    const s = await db.submission.findUnique({ where: { applicationId: old.id } });
    expect(s.shareBp).toBe(2000);
    await expect(db.submission.update({ where: { id: s.id }, data: { shareBp: 1500 } })).rejects.toThrow(/locked/);
    await selected(w, old);
    await w.recruiter.post(`/staff/applications/${old.id}/join`, { joiningDate: daysAgo(0), offeredCtc: 1_200_000 }, pdf).expect(200);
    expect((await db.application.findUnique({ where: { id: old.id } })).referralBp).toBe(2000);
  });
});

describe('money', () => {
  test('F-17 a part payment earns the same part of the commission', async () => {
    await agreement(w, { feeBp: 1000 });
    const p = await freelancer();
    const inv = await invoice(w, await joined(w, p, { ctc: 300_000 }));
    expect(inv.fee).toBe(3_000_000);
    await receive(w, inv, { part: 0.5 });
    expect(await entries()).toMatchObject([{ amount: 300_000, rateBp: 2000 }]);
  });

  test('F-18 leaving after the replacement period keeps what was paid and cancels what was held back', async () => {
    trusted();
    await agreement(w, { replacementDays: 60 });
    const p = await partner('CR');
    const { a } = await readyInJune(w, p);
    await w.admin.post(`/staff/applications/${a.id}/hold-back`, { partnerId: p.partner.id, reason: 'Risk review' }).expect(409); // green
    await db.fraudSignal.create({ data: { code: 'EARLY_LEAVERS', points: 20, partnerId: p.partner.id, evidence: 'x', dedupeKey: 'x' } });
    await w.admin.post(`/staff/applications/${a.id}/hold-back`, { partnerId: p.partner.id, reason: 'Risk review' }).expect(200);
    await travel('2026-06-05');
    expect(await payRun(w, '2026-06-10')).toMatchObject([{ gross: 1_599_360 }]);
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: '2026-06-09', note: 'New job' }).expect(200);
    const sum = (rows) => rows.reduce((n, e) => n + e.amount, 0);
    expect(sum(await entries({ bucket: 'MAIN' }))).toBe(1_599_360);
    expect(sum(await entries({ bucket: 'HELD' }))).toBe(0);
  });

  test('F-19 shares above 50% are reduced in proportion', async () => {
    await agreement(w, { capPlan: 'STEP', capLevel: 3 });
    const [cap, fr] = [await partner('CAP'), await freelancer()];
    await owns(w, cap, daysAgo(200));
    const inv = await invoice(w, await joined(w, fr, { tier: 'FULL_CYCLE' }));
    await receive(w, inv);
    const rows = await entries();
    const share = (kind) => Math.round((rows.find((e) => e.kind === kind).amount / inv.fee) * 10_000) / 100;
    expect([share('CAP'), share('REFERRAL')]).toEqual([20.83, 29.17]);
    expect(rows[0].amount + rows[1].amount).toBe(inv.fee / 2);
  });

  test('F-20 a credit note on a paid invoice is taken back from the next payment', async () => {
    trusted();
    const p = await partner('CR');
    const { inv } = await readyInJune(w, p);
    await travel('2026-06-05');
    await payRun(w, '2026-06-10');
    await w.fin1.post(`/staff/invoices/${inv.id}/credits`, { amount: inv.total / 200, reason: 'Half refunded' }).expect(201);
    const note = await db.creditNote.findFirst();
    await w.fin1.post(`/staff/credits/${note.id}/approve`).expect(403);
    await w.admin.post(`/staff/credits/${note.id}/approve`).expect(200);
    expect(await entries({ type: 'CREDIT' })).toMatchObject([{ amount: -999_600 }]);

    const next = await joined(w, p, { on: '2026-06-10' });
    await receive(w, await invoice(w, next), { on: '2026-06-10' });
    await travel('2026-10-05');
    await confirmStay(w, next);
    expect(await payRun(w, '2026-10-10')).toMatchObject([{ gross: 1_999_200 - 999_600 }]);
  });

  test('F-21 a bank account changed 10 days before the payment moves it to the next month', async () => {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    await travel('2026-05-31');
    await p.post('/partner/profile/bank', account('50100077776666')).expect(201);
    const b = await db.partnerBankAccount.findFirst({ where: { status: 'PENDING' } });
    await w.fin1.post(`/staff/bank-accounts/${b.id}/check`, { nameAtBank: p.partner.name.toUpperCase() }).expect(200);
    await w.admin.post(`/staff/bank-accounts/${b.id}/decide`, { approve: true, note: 'Confirmed by phone' }).expect(200);
    await travel('2026-06-05');
    const { body } = await w.fin1.post('/staff/runs').expect(409);
    expect(body.error).toMatch(/new bank account/);
    await travel('2026-07-05');
    expect(await payRun(w, '2026-07-10')).toHaveLength(1);
  });

  test('F-22 nobody approves their own payment file, and an approved file cannot change', async () => {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    await travel('2026-06-05');
    const { body: run } = await w.admin.post('/staff/runs').expect(201);
    await w.admin.post(`/staff/runs/${run.id}/approve`).expect(409);
    await w.fin1.post(`/staff/runs/${run.id}/approve`).expect(403);
    const second = await staff('SUPER_ADMIN');
    await second.post(`/staff/runs/${run.id}/approve`).expect(200);
    const { fileHash } = await db.payoutRun.findFirst();
    const file = await w.fin1.get(`/staff/runs/${run.id}/file`).expect(200);
    expect(file.headers['x-file-sha256']).toBe(fileHash);
    expect(file.text).toContain('HDFC0001234');
    const row = await db.payout.findFirst();
    await expect(db.payout.update({ where: { id: row.id }, data: { gross: 1, net: 1, tds: 0 } })).rejects.toThrow(/locked/);
    await db.payoutRun.update({ where: { id: run.id }, data: { fileEnc: encrypt('changed') } });
    await w.fin1.get(`/staff/runs/${run.id}/file`).expect(409);
  });

  test('F-27 joined 1 March, 90 days, client paid 15 March: nothing in May, first paid on 10 June', async () => {
    trusted();
    const p = await partner('CR');
    await travel('2026-03-01');
    const a = await joined(w, p, { on: '2026-03-01' });
    const inv = await invoice(w, a);
    await travel('2026-03-16');
    await receive(w, inv, { on: '2026-03-15' });
    await travel('2026-05-10');
    await w.fin1.post('/staff/runs').expect(409);
    await w.recruiter.post(`/staff/applications/${a.id}/guarantee`, { note: 'Too early to ask' }).expect(409);
    expect((await p.get('/partner/earnings').expect(200)).body.entries[0].payDay).toBe('2026-06-10T00:00:00.000Z');
    await travel('2026-05-30');
    await confirmStay(w, a);
    await travel('2026-06-05');
    expect(await payRun(w, '2026-06-10')).toMatchObject([{ gross: 1_999_200 }]);
  });

  test('F-28 half the fee paid gives each side half its share', async () => {
    await agreement(w, { capPlan: 'FLAT', capFlatBp: 2000 });
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, daysAgo(200));
    const inv = await invoice(w, await joined(w, cr));
    expect(inv.fee).toBe(9_996_000);
    await receive(w, inv, { part: 0.5 });
    expect((await entries()).map((e) => [e.kind, e.amount])).toEqual([['REFERRAL', 999_600], ['CAP', 999_600]]);
  });

  test('F-29 120 days needs a reason and a second approval; shares of 55% are never saved', async () => {
    const url = `/staff/clients/${w.client.id}/agreements`;
    const terms = { signedOn: daysAgo(1), feePercent: 8.33, replacementDays: 120, paymentDays: 30, referralSharePercent: 20, capPlan: 'NONE' };
    await w.fin1.post(url, terms, pdf).expect(400);
    await w.admin.post(url, { ...terms, exceptionReason: 'Client insists' }, pdf).expect(201);
    const a = await db.clientAgreement.findFirst({ where: { status: 'DRAFT' } });
    await w.admin.post(`/staff/agreements/${a.id}/decide`, { approve: true }).expect(409);
    await w.fin1.post(`/staff/agreements/${a.id}/decide`, { approve: true }).expect(403);
    expect((await (await partner('CR')).get('/partner/jobs')).body[0].replacementDays).toBe(90);
    await w.admin.post(url, { ...terms, replacementDays: 90, referralSharePercent: 35, capPlan: 'FLAT', capFlatPercent: 20, exceptionReason: 'x y z' }, pdf).expect(400);
    await expect(agreement(w, { referralShareBp: 3500, capPlan: 'FLAT', capFlatBp: 2000 })).rejects.toThrow(/limits/);
    expect(await db.clientAgreement.count()).toBe(2);
  });
});
