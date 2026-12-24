// R-13: what is paid after a partner's agreement ends, and to a nominee.
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { agreement, confirmStay, db, forge, entries, invoice, joined, owns, partner, PASSWORD, payRun, receive, staff, travel, trusted, world } from './helpers.js';
import { partnerBlocks } from '../src/services/money.js';

let w;
let second;
let cap;
let cr;
const FEE = 9_996_000; // 8.33% of ₹12 lakh, in paise
beforeEach(async () => {
  w = await world();
  second = await staff('SUPER_ADMIN');
  await agreement(w, { capPlan: 'STEP', capLevel: 3 });
  [cap, cr] = [await partner('CAP'), await partner('CR')];
});
afterAll(() => db.$disconnect());

const nominee = { name: 'Lakshmi Devi', relation: 'Wife', phone: '9876501234', password: PASSWORD };
const idOf = (p) => p.partner.id;
const end = async (p, kind, extra = {}) => {
  await w.admin.post(`/staff/partners/${idOf(p)}/ending`, { kind, reason: 'Written letter in the file', ...extra }).expect(201);
  const e = await db.partnerEnding.findFirst({ where: { partnerId: idOf(p), status: 'DRAFT' } });
  await second.post(`/staff/endings/${e.id}/decide`, { approve: true, note: 'Read the letter' }).expect(200);
};
const joinsOn = async (on) => { await travel(on); return joined(w, cr, { on }); };
const capEntries = () => entries({ kind: 'CAP' });

describe('ending an agreement', () => {
  test('needs a reason and a second Super Admin', async () => {
    const url = `/staff/partners/${idOf(cap)}/ending`;
    await w.admin.post(url, { kind: 'NO_CAUSE', reason: '' }).expect(400);
    await w.fin1.post(url, { kind: 'NO_CAUSE', reason: 'Written letter' }).expect(403);
    await w.admin.post(url, { kind: 'NO_CAUSE', reason: 'Written letter' }).expect(201);
    await w.admin.post(url, { kind: 'CAUSE', reason: 'Another letter' }).expect(409);
    const e = await db.partnerEnding.findFirst();
    await w.admin.post(`/staff/endings/${e.id}/decide`, { approve: true, note: 'My own request' }).expect(409);
    expect((await db.partner.findUnique({ where: { id: idOf(cap) } })).status).toBe('ACTIVE');
    await expect(db.partnerEnding.update({ where: { id: e.id }, data: { decidedById: w.admin.user.id } })).rejects.toThrow(/two_people/);
    expect((await second.get('/staff/dashboard')).body.queues.endings).toBe(1);
    expect((await second.get('/staff/endings')).body).toMatchObject([{ kind: 'NO_CAUSE', reason: 'Written letter', mine: false }]);
    await second.post(`/staff/endings/${e.id}/decide`, { approve: true, note: 'Read the letter' }).expect(200);
    await second.post(`/staff/endings/${e.id}/decide`, { approve: false, note: 'Changed my mind' }).expect(409);
    await w.admin.post(`/staff/partners/${idOf(cap)}/status`, { status: 'ACTIVE' }).expect(409);
    await cap.post('/partner/leads', {}).expect(403);
    await cap.get('/partner/earnings').expect(200);
    expect((await cap.get('/partner/home')).body).toMatchObject({ status: 'ENDED', notices: [{}] });
  });

  test('a refused request changes nothing and can be made again', async () => {
    await owns(w, cap, '2026-01-10');
    await w.admin.post(`/staff/partners/${idOf(cap)}/ending`, { kind: 'CAUSE', reason: 'Took cash' }).expect(201);
    const e = await db.partnerEnding.findFirst();
    await second.post(`/staff/endings/${e.id}/decide`, { approve: false, note: 'No proof yet' }).expect(200);
    expect(await db.ownershipClaim.findFirst()).toMatchObject({ status: 'ACTIVE', endedOn: null });
    await end(cap, 'CAUSE');
  });

  test('without cause: level 1 for 12 months, and earlier joinings keep their rate', async () => {
    await owns(w, cap, '2025-01-10');
    const before = await joinsOn('2025-03-01');
    await travel('2025-04-10');
    await end(cap, 'NO_CAUSE');
    expect((await db.ownershipClaim.findFirst({ where: { subjectType: 'CLIENT' } })).tailUntil).toEqual(new Date('2026-04-09'));
    expect(before).toMatchObject({ capBp: 2500, capLevel: 3 });
    const during = await joinsOn('2025-05-01');
    expect(during).toMatchObject({ capPartnerId: idOf(cap), capBp: 1000, capLateBp: 500, capLevel: 1 });
    // money for both arrives after the ending
    await receive(w, await invoice(w, before, '2025-05-01'), { on: '2025-05-01' });
    await receive(w, await invoice(w, during), { on: '2025-05-01' });
    expect((await capEntries()).map((e) => e.amount)).toEqual([FEE / 4, FEE / 10]);
    expect(await joinsOn('2026-04-09')).toMatchObject({ capYear: 2, capBp: 500 });
    expect(await joinsOn('2026-04-10')).toMatchObject({ capPartnerId: null, capBp: null });
  });

  test('without cause near the end of the 36 months: only the months that were left', async () => {
    await owns(w, cap, '2022-06-10');
    await travel('2025-04-10');
    await end(cap, 'NO_CAUSE');
    expect(await joinsOn('2025-06-09')).toMatchObject({ capBp: 250 });
    expect(await joinsOn('2025-06-10')).toMatchObject({ capPartnerId: null });
  });

  test('after 36 months nothing is left to continue', async () => {
    await owns(w, cap, '2022-01-10');
    await travel('2025-04-10');
    await end(cap, 'NO_CAUSE');
    expect(await joinsOn('2025-04-11')).toMatchObject({ capPartnerId: null });
  });

  test('a flat plan falls to the level 1 rate, never above the flat rate', async () => {
    await agreement(w, { capPlan: 'FLAT', capFlatBp: 700, decidedAt: new Date('2025-01-01') });
    await owns(w, cap, '2025-01-10');
    await travel('2025-04-10');
    await end(cap, 'NO_CAUSE');
    expect(await joinsOn('2025-05-01')).toMatchObject({ capBp: 700 });
    expect(await joinsOn('2026-02-01')).toMatchObject({ capBp: 500 });
  });

  test('the level 1 yearly limit applies afterwards, and 12 months without an invoice ends it', async () => {
    await agreement(w, { capPlan: 'STEP', capLevel: 3, feeBp: 2000 });
    await owns(w, cap, '2025-01-10', { endsAt: new Date('2025-08-01') });
    await travel('2025-04-10');
    await end(cap, 'NO_CAUSE');
    const a = await (async () => { await travel('2025-05-01'); return joined(w, cr, { on: '2025-05-01', ctc: 18_000_000 }); })();
    const claim = await db.ownershipClaim.findFirst({ where: { subjectType: 'CLIENT' } });
    const late = await joinsOn('2025-08-05');
    expect(late.capPartnerId).toBe(null); // no invoice yet
    await travel('2025-08-06');
    await receive(w, await invoice(w, a, '2025-08-06'), { on: '2025-08-06' });
    expect((await capEntries())[0].amount).toBe(30_000_000); // 10% would be ₹3.6 lakh
    expect(await joinsOn('2025-08-07')).toMatchObject({ capBp: 1000 });
    expect(claim.status).toBe('REVOKED');
  });

  test.each(['CAUSE', 'PARTNER_LEFT'])('%s: earned money is paid, everything later earns nothing', async (kind) => {
    trusted();
    await owns(w, cap, '2026-01-10');
    const [paid, unpaid] = [await joinsOn('2026-03-01'), await joinsOn('2026-03-02')];
    await travel('2026-03-16');
    await receive(w, await invoice(w, paid, '2026-03-01'), { on: '2026-03-15' });
    const waiting = await invoice(w, unpaid, '2026-03-02');
    await travel('2026-04-10');
    await end(cap, kind);
    await travel('2026-04-20');
    await receive(w, waiting, { on: '2026-04-20' });
    expect(await joinsOn('2026-05-01')).toMatchObject({ capPartnerId: null });
    expect(await capEntries()).toMatchObject([{ applicationId: paid.id, amount: FEE / 4 }]);
    await travel('2026-06-05');
    await w.fin1.post('/staff/runs').expect(409); // the client has not confirmed yet
    await confirmStay(w, paid);
    expect((await payRun(w, '2026-06-10')).find((x) => x.partnerId === idOf(cap))).toMatchObject({ gross: FEE / 4 });
  });

  test('shares after the ending still stop at half the fee', async () => {
    await agreement(w, { capPlan: 'STEP', capLevel: 1, referralShareBp: 4500 });
    await owns(w, cap, '2026-01-10');
    await travel('2026-04-10');
    await end(cap, 'NO_CAUSE');
    await receive(w, await invoice(w, await joinsOn('2026-05-01')), { on: '2026-05-01' });
    const rows = await entries();
    expect(rows).toHaveLength(2);
    expect(rows[0].amount + rows[1].amount).toBe(FEE / 2);
  });
});

describe('the nominee', () => {
  test('is saved with the password, and shown to staff', async () => {
    await cap.put('/partner/nominee', { ...nominee, password: 'wrong password 1' }).expect(400);
    await cap.put('/partner/nominee', { ...nominee, phone: cap.partner.phone }).expect(400);
    await cap.put('/partner/nominee', nominee).expect(200);
    expect((await cap.get('/partner/nominee')).body.nominee).toMatchObject({ name: 'Lakshmi Devi', relation: 'Wife' });
    expect((await w.fin1.get(`/staff/partners/${idOf(cap)}/ending`)).body.nominee.phone).toBe('9876501234');
    expect((await cr.get('/partner/nominee')).body.nominee).toBe(null);
  });

  test('receives what was earned plus 6 months at level 1, into a checked and approved account', async () => {
    trusted();
    await forge('Partner', () => db.partner.update({ where: { id: idOf(cap) }, data: { gstRegistered: true, createdAt: new Date('2025-01-01') } }));
    await owns(w, cap, '2026-01-10');
    await travel('2026-02-01');
    await cap.put('/partner/nominee', nominee).expect(200);
    const before = await joinsOn('2026-03-01');
    await receive(w, await invoice(w, before), { on: '2026-03-01' });
    const between = await joinsOn('2026-04-05'); // joined after the death, before it was reported
    expect(between.capBp).toBe(2500);
    await travel('2026-04-10');
    await end(cap, 'DEATH', { diedOn: '2026-04-01' });
    expect(await db.application.findUnique({ where: { id: between.id } })).toMatchObject({ capBp: 1000, capLevel: 1 });
    await cap.get('/partner/home').expect(401);
    expect(await joinsOn('2026-09-30')).toMatchObject({ capPartnerId: idOf(cap), capBp: 1000 });
    expect(await joinsOn('2026-10-01')).toMatchObject({ capPartnerId: null });

    await travel('2026-10-05');
    await confirmStay(w, before);
    const blocks = async () => (await w.fin1.get('/staff/finance').expect(200)).body.balances.find((b) => b.partner.id === idOf(cap)).blocks;
    expect(await blocks()).toEqual(['No approved bank account for the nominee']);
    const url = `/staff/partners/${idOf(cap)}/nominee-bank`;
    const bank = (n) => ({ holder: 'Lakshmi Devi', account: n, accountAgain: n, ifsc: 'HDFC0001234' });
    await w.recruiter.post(url, bank('50100011112222')).expect(403);
    await w.admin.post(url, bank('50100011112222')).expect(201);
    const row = await db.partnerBankAccount.findFirst({ where: { forNominee: true } });
    await w.admin.post(`/staff/bank-accounts/${row.id}/decide`, { approve: true, note: 'Called her' }).expect(409);
    expect((await w.fin1.post(`/staff/bank-accounts/${row.id}/check`, { nameAtBank: 'LAKSHMI DEVI' }).expect(200)).body.matched).toBe(true);
    await w.admin.post(`/staff/bank-accounts/${row.id}/decide`, { approve: true, note: 'Called her' }).expect(409); // typed it
    await second.post(`/staff/bank-accounts/${row.id}/decide`, { approve: true, note: 'Called her' }).expect(200);
    expect(await blocks()).toMatchObject([expect.stringMatching(/New bank account/)]); // it waits 15 days, like any change
    await travel('2026-11-05');
    const payouts = await payRun(w, '2026-11-10');
    expect(payouts.find((x) => x.partnerId === idOf(cap))).toMatchObject({ bankAccountId: row.id, gross: FEE / 4, gst: 0 });
    expect((await w.admin.post('/staff/audit/verify')).body.ok).toBe(true);
  });

  test("another name at the bank, an employee's account or another partner's account is refused", async () => {
    await cap.put('/partner/nominee', nominee).expect(200);
    const url = `/staff/partners/${idOf(cap)}/nominee-bank`;
    const other = await partner('CR', { bank: '50100099998888' });
    const bank = (n) => ({ holder: 'Lakshmi Devi', account: n, accountAgain: n, ifsc: 'HDFC0001234' });
    await w.fin1.post(url, bank('50100011112222')).expect(404); // the partner is alive
    await end(cap, 'DEATH', { diedOn: new Date().toISOString().slice(0, 10) });
    await w.fin1.post(url, bank('50100099998888')).expect(409);
    expect((await db.fraudSignal.findMany({ where: { partnerId: idOf(other) } })).map((s) => s.code)).toEqual(['SHARED_BANK']);
    await w.fin1.post(url, bank('50100011112222')).expect(201);
    const row = await db.partnerBankAccount.findFirst({ where: { forNominee: true } });
    expect((await w.fin2.post(`/staff/bank-accounts/${row.id}/check`, { nameAtBank: cap.partner.name })).body.matched).toBe(false);
  });

  test('payments wait from the report on, and a nominee saved after the death is not paid', async () => {
    await forge('Partner', () => db.partner.update({ where: { id: idOf(cap) }, data: { createdAt: new Date('2025-01-01') } }));
    await travel('2026-04-05');
    await cap.put('/partner/nominee', nominee).expect(200);
    await travel('2026-04-10');
    const url = `/staff/partners/${idOf(cap)}/ending`;
    await w.admin.post(url, { kind: 'DEATH', reason: 'Certificate in the file' }).expect(400);
    await w.admin.post(url, { kind: 'DEATH', reason: 'Certificate in the file', diedOn: '2026-04-11' }).expect(400);
    await w.admin.post(url, { kind: 'DEATH', reason: 'Certificate in the file', diedOn: '2026-04-01' }).expect(201);
    await cap.put('/partner/nominee', { ...nominee, name: 'Someone Else' }).expect(409);
    const { reasons } = await partnerBlocks(db, await db.partner.findUnique({ where: { id: idOf(cap) } }));
    expect(reasons).toEqual(['Reported as deceased, waiting for approval', 'The nominee was saved after the date of death']);
  });
});
