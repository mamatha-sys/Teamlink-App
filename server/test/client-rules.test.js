// Client partner rules of V2: R-06 to R-12, R-39, R-40, and the loopholes CAP-1 to CAP-24.
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { change } from '../src/db.js';
import { addDays, today, ymd } from '../src/lib/dates.js';
import { decideBy, headId } from '../src/services/client-groups.js';
import { signal } from '../src/services/fraud.js';
import { agreement, daysAgo, db, forge, entries, invoice, job, joined, owns, partner, pdf, receive, refer, staff, travel, uniquePhone, world } from './helpers.js';

let w;
let cap;
beforeEach(async () => { w = await world(); cap = await partner('CAP'); });
afterAll(() => db.$disconnect());

const lead = (extra = {}) => ({ companyName: 'Sunrise Foods Pvt Ltd', domain: 'sunrise.example', contactName: 'Meena', phone: uniquePhone(), gstin: '36ABCCS1234F1Z5', relationship: 'Old colleague', ...extra });
const send = async (p, extra) => { const { body } = await p.post('/partner/leads', lead(extra)).expect(201); return db.clientLead.findUnique({ where: { code: body.code } }); };
const accept = (l, extra = {}) => w.admin.post(`/staff/leads/${l.id}/accept`, { note: 'Not in TeamLink', ...extra });
const kyc = (extra = {}) => ({ gstin: '36ABCCS1234F1Z5', cin: 'U15400TG2015PTC100001', directors: '01234567, 07654321', registeredOn: '2015-06-10', note: 'Visited the office', ...extra });
const terms = (extra = {}) => ({ signedOn: daysAgo(0), feePercent: 10, replacementDays: 60, paymentDays: 30, referralSharePercent: 20, capPlan: 'STEP', capLevel: 1, capDisclosure: true, capSignatory: 'Suresh Iyer, Director', ...extra });
const other = (extra = {}) => db.client.create({ data: { code: `CLI-${uniquePhone()}`, name: 'Other', nameKey: 'other', ...extra } });
const group = (a, b) => w.admin.post(`/staff/clients/${a.id}/group`, { withId: b.id, reason: 'Same directors' });
const owner = async (c) => db.ownershipClaim.findFirst({ where: { subjectType: 'CLIENT', subjectId: await headId(db, c.id), status: 'ACTIVE' } });
const related = (a, b) => change((tx) => signal(tx, {}, { code: 'SHARED_DEVICE', partnerId: a.partner.id, key: [a.partner.id, b.partner.id].sort().join(':'), evidence: 'one device' }));

describe('leads', () => {
  test('R-06 the decision is due in five working days', async () => {
    expect(ymd(decideBy(new Date('2026-01-01T06:00:00Z')))).toBe('2026-01-08'); // Thursday to Thursday
    expect(ymd(decideBy(new Date('2026-01-03T06:00:00Z')))).toBe('2026-01-09'); // sent on a Saturday
    await send(cap);
    expect((await cap.get('/partner/leads').expect(200)).body[0].decideBy).toBeTruthy();
  });

  test('CAP-21 the first lead for a company is decided first', async () => {
    const l1 = await send(cap);
    const l2 = await send(await partner('CAP'), { companyName: 'SUNRISE FOODS LIMITED' });
    expect((await accept(l2).expect(409)).body.error).toMatch(l1.code);
    expect((await w.admin.get('/staff/leads').expect(200)).body.find((l) => l.id === l2.id).hints).toContain(`${l1.code} from another partner came first`);
    await w.recruiter.post('/staff/clients', { name: 'Anything', gstin: '29ABCCS1234F1Z9' }).expect(409); // staff cannot slip it in as their own
    await w.admin.post(`/staff/leads/${l1.id}/reject`, { note: 'No reply' }).expect(200);
    await accept(l2).expect(200);
  });

  test('CAP-12 a partner cannot introduce the company they work for', async () => {
    await cap.post('/partner/leads', lead({ phone: cap.partner.phone })).expect(409);
    await cap.post('/partner/leads', lead({ domain: 'partner.test' })).expect(409);
    expect((await db.fraudSignal.findFirst()).code).toBe('CLIENT_PERSON');
    expect(await db.clientLead.count()).toBe(0);
  });

  test('CAP-3 a related account cannot take over an ended lead', async () => {
    const wife = await partner('CAP');
    await related(wife, cap);
    const l = await send(cap);
    await w.admin.post(`/staff/leads/${l.id}/reject`, { note: 'No reply' }).expect(200);
    await wife.post('/partner/leads', lead()).expect(409);
    await (await partner('CAP')).post('/partner/leads', lead()).expect(201);
  });

  test('CAP-20 someone related to the client partner cannot send candidates to that client', async () => {
    const cr = await partner('CR');
    await owns(w, cap, daysAgo(30));
    await related(cr, cap);
    await refer(w, cr).expect(409);
    await refer(w, await partner('CR')).expect(201);
  });

  test('R-07 a noted contact blocks a claim for 24 months; an old customer pays 5% for 12 months', async () => {
    const c = await other({ pan: 'ABCCS1234F', gstin: '36ABCCS1234F1Z5', invoicedBefore: true });
    await w.recruiter.post(`/staff/clients/${c.id}/contact`, { on: daysAgo(700), note: 'Called the owner' }).expect(200);
    await cap.post('/partner/leads', lead()).expect(409);
    await db.client.update({ where: { id: c.id }, data: { lastContactOn: new Date(daysAgo(800)) } });
    await accept(await send(cap), { clientId: c.id }).expect(200);
    expect((await owner(c)).reactivation).toBe(true);
  });
});

describe('client groups', () => {
  test('CAP-13 a new company of an owned group belongs to the same partner, on the same clock', async () => {
    await agreement(w);
    await owns(w, cap, '2024-01-10');
    await travel('2026-01-20');
    const sister = await other({ name: 'Bright Yarns', nameKey: 'bright yarns', directors: ['01234567'] });
    await db.client.update({ where: { id: w.client.id }, data: { directors: ['01234567'] } });
    expect((await w.admin.get(`/staff/clients/${sister.id}/care`).expect(200)).body.alike).toMatchObject([{ id: w.client.id, why: 'Same director' }]);
    await w.recruiter.post(`/staff/clients/${sister.id}/group`, { withId: w.client.id, reason: 'Same directors' }).expect(403);
    await group(sister, w.client).expect(200);
    await agreement({ ...w, client: sister }, { capPlan: 'STEP' });
    const j = await job({ ...w, client: sister });
    expect(await joined(w, await partner('CR'), { on: '2026-01-20', jobId: j.id })).toMatchObject({ capPartnerId: cap.partner.id, capYear: 3, capBp: 250 });
    await db.client.update({ where: { id: sister.id }, data: { domain: 'yarns.example' } });
    await (await partner('CAP')).post('/partner/leads', lead({ domain: 'yarns.example' })).expect(409);
  });

  test('joining two owned clients keeps the older owner only', async () => {
    const late = await partner('CAP');
    const c = await other({ lastContactOn: null });
    await owns(w, cap, '2025-01-10');
    await db.ownershipClaim.create({ data: { subjectType: 'CLIENT', subjectId: c.id, partnerId: late.partner.id, status: 'ACTIVE', clockStart: new Date('2025-06-10'), endsAt: new Date('2036-01-01') } });
    await group(w.client, c).expect(200);
    expect(await owner(w.client)).toMatchObject({ partnerId: cap.partner.id, subjectId: c.id, clockStart: new Date('2025-01-10') });
    expect(await db.ownershipClaim.count({ where: { subjectType: 'CLIENT', status: 'ACTIVE' } })).toBe(1);
    const { body } = await w.admin.get('/staff/clients').expect(200);
    expect(body.map((x) => x.owner?.code)).toEqual([cap.partner.code, cap.partner.code]);
    await group(w.client, c).expect(409);
  });

  test('a lead that looks like a known client needs a decision; in its group it is a reactivation', async () => {
    const old = await other({ name: 'Sunrise', nameKey: 'sunrise', domain: 'sunrise.example', pan: 'ABCCS9999F', invoicedBefore: true });
    const l = await send(cap);
    expect((await accept(l).expect(409)).body.error).toMatch(/same group/);
    await accept(l, { groupWithId: old.id }).expect(200);
    const c = await db.client.findFirst({ where: { pan: 'ABCCS1234F' } });
    expect(c.groupId).toBe(old.id);
    expect(await owner(c)).toMatchObject({ subjectId: old.id, reactivation: true });
    expect((await cap.get('/partner/leads').expect(200)).body[0].protectedUntil).toBeTruthy();
  });

  test('CAP-24 the level 1 limit of 3 lakh is for the whole group', async () => {
    await agreement(w, { capPlan: 'STEP', feeBp: 2000 });
    const sister = await other({ groupId: w.client.id });
    await agreement({ ...w, client: sister }, { capPlan: 'STEP', feeBp: 2000 });
    const j = await job({ ...w, client: sister });
    await owns(w, cap, daysAgo(200));
    const cr = await partner('CR');
    for (const jobId of [w.job.id, j.id]) await receive(w, await invoice(w, await joined(w, cr, { ctc: 10_000_000, jobId })));
    expect((await entries({ kind: 'CAP' })).map((e) => e.amount)).toEqual([20_000_000, 10_000_000]);
  });
});

describe('who may earn on a client', () => {
  const accepted = async () => { await accept(await send(cap)).expect(200); return db.client.findFirst({ where: { pan: 'ABCCS1234F' } }); };
  const draft = async (c, extra) => { await w.recruiter.post(`/staff/clients/${c.id}/agreements`, terms(extra), pdf).expect(201); return db.clientAgreement.findFirst({ where: { status: 'DRAFT' }, orderBy: { createdAt: 'desc' } }); };

  test('R-10 the company is checked before a client partner can earn', async () => {
    const c = await accepted();
    const a = await draft(c);
    const approve = (by = w.admin) => by.post(`/staff/agreements/${a.id}/decide`, { approve: true });
    const check = (extra, by = w.recruiter) => by.post(`/staff/clients/${c.id}/kyc`, kyc(extra));
    expect((await approve().expect(409)).body.error).toMatch(/Check the company/);
    for (const wrong of [{ cin: '' }, { directors: '' }, { gstin: '' }, { gstin: '36AABCB1234M1Z5' }, { registeredOn: '2016-01-01' }, { cin: 'X1' }]) await check(wrong).expect(400);
    await check({ cin: `U15400TG${addDays(today(), -100).getUTCFullYear()}PTC100001`, registeredOn: daysAgo(100) }).expect(200);
    expect((await approve().expect(409)).body.error).toMatch(/less than 12 months/);
    await check({}, w.admin).expect(200);
    await approve().expect(409); // the same person checked it
    await approve(await staff('SUPER_ADMIN')).expect(200);
    expect(await owner(c)).toMatchObject({ clockStart: today() });
  });

  test('R-10 the disclosure is signed by a named signatory, not by HR', async () => {
    const c = await accepted();
    const url = `/staff/clients/${c.id}/agreements`;
    await w.recruiter.post(url, terms({ capSignatory: '' }), pdf).expect(400);
    await w.recruiter.post(url, terms({ capSignatory: 'Meena, HR Manager' }), pdf).expect(400);
    await draft(c);
  });

  test('R-10, CAP-18 nothing is earned on government clients, their companies, or people already joined', async () => {
    await cap.post('/partner/leads', lead({ gstin: '36ABCGS1234F1Z5' })).expect(400);
    await accept(await send(cap), { isGovernment: true }).expect(409);
    await agreement(w, { capPlan: 'STEP' });
    await owns(w, cap, daysAgo(200));
    const a = await joined(w, await partner('CR'));
    expect(a.capBp).toBe(1000);
    // A CIN with GOI is a central government company.
    await w.recruiter.post(`/staff/clients/${w.client.id}/kyc`, kyc({ gstin: '36AABCB1234M1Z5', cin: 'L15400TG2015GOI100001' })).expect(200);
    await receive(w, await invoice(w, a));
    expect(await entries({ kind: 'CAP' })).toHaveLength(0);
    expect((await joined(w, await partner('CR'))).capPartnerId).toBe(null);
    await w.admin.post(`/staff/clients/${w.client.id}/agreements`, terms(), pdf).expect(400);
    await w.admin.post(`/staff/clients/${w.client.id}/government`, { isGovernment: false, reason: 'They say so' }).expect(409);
  });

  test('an old agreement does not pay a new client partner', async () => {
    await agreement(w, { capPlan: 'STEP' });
    await accept(await send(cap, { gstin: '36AABCB1234M1Z5' }), { clientId: w.client.id }).expect(200);
    expect((await joined(w, await partner('CR'))).capPartnerId).toBe(null);
  });

  test('a client moved by a dispute earns for the new partner only after a new disclosure', async () => {
    const wrong = await partner('CAP');
    await agreement(w, { capPlan: 'STEP' });
    await owns(w, wrong, daysAgo(100));
    const l = await db.clientLead.create({ data: { code: 'LEAD-X', partnerId: cap.partner.id, companyName: 'Bright Mills', nameKey: 'bright mills', pan: 'AABCB1234M', contactName: 'Meena', phone: '9', phoneKey: '9', relationship: 'Friend', status: 'REJECTED', closedAt: new Date(), clientId: w.client.id } });
    await cap.post('/partner/disputes', { leadId: l.id, reason: 'I introduced this company first' }).expect(201);
    await w.fraud.post(`/staff/disputes/${(await db.dispute.findFirst()).id}/resolve`, { uphold: true, resolution: 'The emails show it' }).expect(200);
    expect((await owner(w.client)).partnerId).toBe(cap.partner.id);
    expect((await db.clientLead.findUnique({ where: { id: l.id } })).status).toBe('ACCEPTED');
    expect((await joined(w, await partner('CR'), { on: daysAgo(0) })).capPartnerId).toBe(null);
    await w.recruiter.post(`/staff/clients/${w.client.id}/kyc`, kyc({ gstin: '36AABCB1234M1Z5' })).expect(200);
    const a = await draft(w.client);
    await w.admin.post(`/staff/agreements/${a.id}/decide`, { approve: true }).expect(200);
    expect((await joined(w, await partner('CR'), { on: daysAgo(0) })).capPartnerId).toBe(cap.partner.id);
  });
});

describe('the clock and the rate', () => {
  test('CAP-14 the clock is the signing or the first invoice, whichever is first, and a renewal keeps it', async () => {
    const claim = await owns(w, cap, daysAgo(300), { clockStart: null });
    await invoice(w, await joined(w, await partner('CR')));
    const clock = async () => ymd((await db.ownershipClaim.findUnique({ where: { id: claim.id } })).clockStart);
    expect(await clock()).toBe(daysAgo(100));
    await w.recruiter.post(`/staff/clients/${w.client.id}/kyc`, kyc({ gstin: '36AABCB1234M1Z5' })).expect(200);
    for (const [signedOn, expected] of [[daysAgo(120), daysAgo(120)], [daysAgo(1), daysAgo(120)]]) {
      await w.recruiter.post(`/staff/clients/${w.client.id}/agreements`, terms({ signedOn }), pdf).expect(201);
      const a = await db.clientAgreement.findFirst({ where: { status: 'DRAFT' } });
      await w.admin.post(`/staff/agreements/${a.id}/decide`, { approve: true }).expect(200);
      expect(await clock()).toBe(expected);
    }
  });

  test('R-09 a late invoice does not bring back an ownership that ended', async () => {
    const claim = await owns(w, cap, daysAgo(500), { endsAt: new Date(daysAgo(50)) });
    await invoice(w, await joined(w, await partner('CR')), daysAgo(10));
    expect((await db.ownershipClaim.findUnique({ where: { id: claim.id } })).status).toBe('REVOKED');
  });

  test('R-12 below 8.33% the rate is half, also for a flat share', async () => {
    await owns(w, cap, daysAgo(200));
    await agreement(w, { capPlan: 'STEP', capLevel: 2, feeBp: 832 });
    expect(await joined(w, await partner('CR'))).toMatchObject({ capBp: 750, capLateBp: 500, capLevel: 2 });
    await agreement(w, { capPlan: 'FLAT', capFlatBp: 2000, feeBp: 800 });
    expect(await joined(w, await partner('CR'))).toMatchObject({ capBp: 1000, capLateBp: 500 });
  });

  test('CAP-5 the Super Admin sets the level, from the next quarter', async () => {
    await agreement(w, { capPlan: 'STEP', capLevel: 3 });
    await owns(w, cap, '2026-01-05');
    await travel('2026-02-10');
    const url = `/staff/clients/${w.client.id}/level`;
    await w.recruiter.post(url, { level: 1, reason: 'No activity recorded' }).expect(403);
    await w.admin.post(url, { level: 1, reason: 'No activity recorded' }).expect(200);
    expect(await joined(w, await partner('CR'), { on: '2026-02-10' })).toMatchObject({ capBp: 2500, capLateBp: 1500, capLevel: 3 });
    await travel('2026-04-01');
    expect(await joined(w, await partner('CR'), { on: '2026-04-01' })).toMatchObject({ capBp: 1000, capLateBp: 500, capLevel: 1 });
    expect((await w.admin.get(`/staff/clients/${w.client.id}/care`).expect(200)).body.level.now).toBe(1);
    await forge('Requirement', () => db.requirement.update({ where: { id: w.job.id }, data: { referralShareBp: 3000 } }));
    await w.admin.post(url, { level: 3, reason: 'Runs the account' }).expect(400); // 30% and 25%
    await w.admin.post(`/staff/clients/${w.client.id}/agreements`, terms({ capLevel: 3, signedOn: '2026-04-01' }), pdf).expect(400);
  });

  test('R-40 money more than 90 days late pays one level less, and the invoice moves to TeamLink', async () => {
    await agreement(w, { capPlan: 'STEP', capLevel: 1 });
    await owns(w, cap, daysAgo(300));
    const inv = await invoice(w, await joined(w, await partner('CR'), { on: daysAgo(150) }));
    expect((await cap.get('/partner/invoices').expect(200)).body[0].chasedBy).toBe('TEAMLINK');
    await receive(w, inv, { on: daysAgo(0) });
    expect((await entries({ kind: 'CAP' }))[0].rateBp).toBe(500);
  });
});
