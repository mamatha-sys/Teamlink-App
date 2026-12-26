import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { limits, PARTS } from '../src/services/monthly.js';
import { verifyChain } from '../src/lib/audit.js';
import { agreement, db, forge, entries, invoice, joined, owns, partner, PASSWORD, payRun, readyInJune, receive, share, staff, travel, trusted, world } from './helpers.js';

let w;
beforeEach(async () => { w = await world(); });
afterAll(() => db.$disconnect());

const view = async (month = '') => (await w.admin.get(`/staff/monthly-check?month=${month}`).expect(200)).body;
const list = (v, part) => v.parts.find((p) => p.part === part).list;
const tick = async (part, note, month) => {
  const v = await view();
  return w.admin.post(`/staff/monthly-check/${month ?? v.month}/${part}`, { note, seenTo: v.at });
};
const tickAll = async (...skip) => { for (const p of Object.keys(PARTS)) if (!skip.includes(p)) expect((await tick(p)).status).toBe(200); };

describe('ticking', () => {
  test('only a Super Admin sees or ticks it', async () => {
    for (const who of [w.recruiter, w.fin1, w.fraud, await partner('FR')]) {
      expect([401, 403]).toContain((await who.get('/staff/monthly-check')).status);
      expect([401, 403]).toContain((await who.post('/staff/monthly-check/2026-06/BANKS')).status);
    }
    expect((await w.fin1.get('/staff/dashboard').expect(200)).body.monthlyCheck).toBeUndefined();
  });

  test('a tick keeps who, when and the note, is audited, and can be opened again', async () => {
    await travel('2026-06-06');
    expect((await tick('BANKS', 'Called both partners')).status).toBe(200);
    expect((await tick('BANKS')).status).toBe(409);
    const v = await view();
    expect(v.parts.find((p) => p.part === 'BANKS').done).toMatchObject({ byId: w.admin.user.id, note: 'Called both partners', at: '2026-06-06T06:00:00.000Z' });
    expect(v.staff[w.admin.user.id]).toBe(w.admin.user.name);
    await w.admin.post('/staff/monthly-check/2026-06/BANKS/undo').expect(200);
    await w.admin.post('/staff/monthly-check/2026-06/BANKS/undo').expect(409);
    expect((await db.auditLog.findMany({ where: { entity: 'MonthlyCheck' }, orderBy: { seq: 'asc' } })).map((r) => r.detail)).toEqual(['2026-06, Bank account changes: Called both partners', '2026-06, Bank account changes']);
    expect((await verifyChain(db)).ok).toBe(true);
  });

  test('another month, an unknown part or a time in the future is refused', async () => {
    await travel('2026-06-06');
    expect((await tick('BANKS', '', '2026-05')).status).toBe(409);
    expect((await tick('BANKS', '', '2026-07')).status).toBe(409);
    expect((await tick('constructor')).status).toBe(404);
    await w.admin.post('/staff/monthly-check/2026-06/BANKS', { seenTo: '2026-06-07T00:00:00Z' }).expect(409);
    await w.admin.post('/staff/monthly-check/2026-06/BANKS', {}).expect(400);
    await w.admin.get('/staff/monthly-check?month=2026-07').expect(404);
  });

  test('the dashboard shows it from the 5th until every part is ticked', async () => {
    const due = async () => (await w.admin.get('/staff/dashboard').expect(200)).body.monthlyCheck;
    await travel('2026-06-04');
    expect(await due()).toBeNull();
    await travel('2026-06-05');
    expect(await due()).toMatchObject({ left: 8, late: false });
    await tick('BANKS');
    await travel('2026-06-10');
    expect(await due()).toMatchObject({ left: 7, late: true });
    await tickAll('BANKS');
    expect(await due()).toBeNull();
  });
});

describe('the lists', () => {
  test('a list starts where the last tick ended, even after a skipped month', async () => {
    await travel('2026-06-05');
    const old = await partner('FR', { createdAt: new Date() }); // the database's own clock does not travel
    await travel('2026-06-06');
    await tick('PARTNERS');
    await travel('2026-06-07');
    const fresh = await partner('FR', { status: 'PENDING', verifiedAt: null, createdAt: new Date() });
    await travel('2026-08-06');
    const { partners } = list(await view(), 'PARTNERS');
    expect(partners.map((p) => p.id)).toEqual([fresh.partner.id]);
    expect(partners.map((p) => p.id)).not.toContain(old.partner.id);
    const june = await view('2026-06');
    expect(june.current).toBe(false);
    expect(list(june, 'PARTNERS')).toBeNull();
  });

  test('something that arrives while the list is open stays for next month', async () => {
    await travel('2026-06-06');
    const { at } = await view();
    await travel(new Date('2026-06-06T07:00:00Z'));
    const p = await partner('FR', { createdAt: new Date() });
    await w.admin.post('/staff/monthly-check/2026-06/PARTNERS', { seenTo: at }).expect(200);
    await travel('2026-07-06');
    expect(list(await view(), 'PARTNERS').partners.map((x) => x.id)).toEqual([p.partner.id]);
  });

  test('staff matches by phone, email and salary account', async () => {
    const [a, b, c] = [await partner('FR'), await partner('CR'), await partner('CR')];
    await staff('RECRUITER', { phoneKey: a.partner.phoneKey, name: 'Ravi' });
    await db.user.update({ where: { id: w.fin1.user.id }, data: { bankHash: (await db.partnerBankAccount.findFirst({ where: { partnerId: b.partner.id } })).accountHash } });
    const { matches } = list(await view(), 'PARTNERS');
    expect(matches.map((m) => [m.partner.id, m.who]).sort()).toEqual([[a.partner.id, 'employee Ravi'], [b.partner.id, `employee ${w.fin1.user.name}`]].sort());
    expect(matches.some((m) => m.partner.id === c.partner.id)).toBe(false);
  });

  test('a refused employee account still shows as a match', async () => {
    const p = await partner('FR');
    await db.fraudSignal.create({ data: { code: 'STAFF_ACCOUNT', points: 40, partnerId: p.partner.id, evidence: 'Account ending 0001 belongs to employee Ravi', dedupeKey: 'x' } });
    expect(list(await view(), 'PARTNERS').matches).toMatchObject([{ partner: { id: p.partner.id }, who: 'Account ending 0001 belongs to employee Ravi' }]);
  });

  test('a changed bank account is listed, a first one is not', async () => {
    await travel('2026-06-06');
    const [p] = [await partner('FR'), await partner('FR')];
    await travel('2026-06-07');
    await db.partnerBankAccount.create({ data: { partnerId: p.partner.id, holder: 'x', accountEnc: 'x', accountHash: 'x', last4: '7777', ifsc: 'HDFC0001234' } });
    expect(list(await view(), 'BANKS')).toMatchObject([{ last4: '7777', partner: { id: p.partner.id }, phone: p.partner.phone }]);
  });

  test('rates, ownership, overrides and roles are taken from the audit log', async () => {
    const p = await partner('FR');
    await w.admin.post(`/staff/partners/${p.partner.id}/tds`, { percent: 5, reason: 'Accountant said so' }).expect(200);
    await w.admin.post(`/staff/jobs/${w.job.id}/share`, { percent: 25, reason: 'Hard to fill' }).expect(200);
    await w.admin.post('/staff/users', { name: 'New person', email: 'new@teamlink.test', phone: '9876500011', role: 'FINANCE', password: PASSWORD }).expect(201);
    await w.admin.post(`/staff/partners/${p.partner.id}/status`, { status: 'SUSPENDED', note: 'x y z' }).expect(200);
    await w.admin.post(`/staff/partners/${p.partner.id}/status`, { status: 'ACTIVE' }).expect(200);
    const { rows, total } = list(await view(), 'CHANGES');
    expect(rows.map((r) => [r.kind, r.action])).toEqual([['Overrides', 'Partner active'], ['Roles', 'Staff login created'], ['Rates', 'Rate change entered'], ['Rates', 'Rate change entered']]);
    expect(total).toBe(4);
  });

  test('unmatched payments, credit notes and money taken back', async () => {
    const p = await partner('CR');
    const { a, inv } = await readyInJune(w, p);
    await travel('2026-06-06');
    expect(list(await view(), 'PAYMENTS')).toEqual([]);
    await w.fin1.post(`/staff/invoices/${inv.id}/credits`, { amount: inv.total / 200, reason: 'Discount agreed' }).expect(201);
    const c = await db.creditNote.findFirst();
    expect(list(await view(), 'CREDITS')).toMatchObject({ credits: [{ number: c.number, approvedById: null }], clawbacks: [] });
    await w.admin.post(`/staff/credits/${c.id}/approve`).expect(200);
    expect(list(await view(), 'CREDITS').clawbacks).toMatchObject([{ application: a.code, note: c.number }]);
    const other = await invoice(w, await joined(w, p, { on: '2026-06-01' }));
    const id = await receive(w, other, { on: '2026-06-05', match: false });
    expect(list(await view(), 'PAYMENTS')).toMatchObject([{ id, received: other.total, recordedById: w.fin1.user.id }]);
  });
});

describe('unusual payments', () => {
  test('commission above 45% is listed, exactly 45% is not', async () => {
    const [fr, cap] = [await partner('FR'), await partner('CAP')];
    await share(w, fr);
    await owns(w, cap, '2026-01-01');
    await agreement(w, { capPlan: 'FLAT', capFlatBp: 1000 });
    await readyInJune(w, fr, { tier: 'FULL_CYCLE' }); // 35 + 10
    expect(list(await view(), 'EXCEPTIONS').high).toEqual([]);
    await agreement(w, { capPlan: 'FLAT', capFlatBp: 1200 });
    const { a } = await readyInJune(w, fr, { tier: 'FULL_CYCLE' }); // 35 + 12
    expect(list(await view(), 'EXCEPTIONS').high).toMatchObject([{ code: a.code, shareBp: 4700, partners: expect.arrayContaining([fr.partner.name, cap.partner.name]) }]);
  });

  test('one person earning commission on two joinings, and a large payout', async () => {
    trusted();
    const p = await partner('CR');
    const { a } = await readyInJune(w, p, { ctc: 6_000_000 });
    const b = await readyInJune(w, p);
    let v = list(await view(), 'EXCEPTIONS');
    expect(v.duplicates).toEqual([]);
    const one = await db.application.findUnique({ where: { id: a.id }, include: { candidate: true } });
    const two = await db.application.findUnique({ where: { id: b.a.id } });
    await db.candidate.update({ where: { id: two.candidateId }, data: { nameKey: one.candidate.nameKey, dob: one.candidate.dob } });
    await travel('2026-06-06');
    await w.fin1.post('/staff/runs').expect(201);
    v = list(await view(), 'EXCEPTIONS');
    expect(v.duplicates).toHaveLength(1);
    expect(v.duplicates[0].joinings.map((j) => j.code).sort()).toEqual([a.code, two.code].sort());
    const payout = await db.payout.findFirst();
    expect(payout.gross).toBeGreaterThanOrEqual(limits.largePayout);
    expect(v.large.map((x) => x.number)).toEqual([payout.number]);
  });

  test('one employee behind most of a partner’s calls', async () => {
    const p = await partner('FR');
    const second = await staff('RECRUITER');
    const third = await staff('RECRUITER');
    const claim = (by, i) => db.ownershipClaim.create({ data: { subjectType: 'CANDIDATE', subjectId: `c${by.user.id}${i}`, partnerId: p.partner.id, status: 'ACTIVE', endsAt: new Date('2036-01-01'), decidedById: by.user.id, decidedAt: new Date() } });
    for (const [by, times] of [[w.recruiter, 3], [second, 1]]) for (let i = 0; i < times; i += 1) await claim(by, i);
    expect(list(await view(), 'EXCEPTIONS').oneEmployee).toEqual([]); // four calls are too few to judge
    await claim(third, 0);
    expect(list(await view(), 'EXCEPTIONS').oneEmployee).toMatchObject([{ employeeId: w.recruiter.user.id, shareBp: 6000, count: 5 }]);
  });

  test('one partner with most of the commission', async () => {
    const [big, small] = [await partner('CR'), await partner('CR')];
    for (let i = 0; i < 4; i += 1) await readyInJune(w, big);
    expect(list(await view(), 'EXCEPTIONS').onePartner).toEqual([]);
    await readyInJune(w, small);
    expect(list(await view(), 'EXCEPTIONS').onePartner).toMatchObject([{ id: big.partner.id, shareBp: 8000 }]);
  });
});

describe('random payments', () => {
  async function paid(count) {
    trusted();
    const two = [await partner('CR'), await partner('CR')];
    const done = [];
    for (let i = 0; i < count; i += 1) done.push(await readyInJune(w, two[i % 2]));
    await travel('2026-06-05');
    await payRun(w, '2026-06-10');
    return done;
  }

  test('five are chosen once, stay the same, and are traced to their proof', async () => {
    await db.requirement.update({ where: { id: w.job.id }, data: { openings: 7 } });
    await paid(7);
    await travel('2026-07-06');
    const lines = list(await view(), 'LINES');
    expect(new Set(lines.map((l) => l.application)).size).toBe(5);
    expect(list(await view(), 'LINES')).toEqual(lines);
    expect(await db.auditLog.count({ where: { action: 'Monthly check: random payments chosen' } })).toBe(1);
    for (const l of lines) {
      const a = await db.application.findUnique({ where: { code: l.application }, include: { invoice: { include: { payments: true } } } });
      expect(l).toMatchObject({ joining: { fileId: a.joiningProofId }, guarantee: { byId: w.recruiter.user.id }, receipts: [{ reference: a.invoice.payments[0].reference }], payout: { reference: expect.stringMatching(/^NEFT/) } });
      expect(l.consent.at).toBeTruthy();
    }
    await w.admin.get(`/staff/files/${lines[0].joining.fileId}`).expect(200);

    // Next month takes only what was not chosen before.
    await tick('LINES');
    await tickAll('LINES');
    await forge('Payout', () => db.payout.updateMany({ data: { paidOn: new Date('2026-07-10') } }));
    await travel('2026-08-06');
    const next = list(await view(), 'LINES');
    expect(next).toHaveLength(2);
    expect(next.some((l) => lines.some((x) => x.application === l.application))).toBe(false);
    expect(list(await view('2026-07'), 'LINES').map((l) => l.id)).toEqual(lines.map((l) => l.id));
  });

  test('payments from a skipped month are still in the choice', async () => {
    await paid(2);
    await travel('2026-09-06');
    expect(list(await view(), 'LINES')).toHaveLength(2);
  });

  test('two screens opened together get the same choice', async () => {
    await paid(6);
    await travel('2026-07-06');
    const [a, b] = await Promise.all([view(), view()]);
    expect(list(a, 'LINES')).toEqual(list(b, 'LINES'));
    expect(await db.monthlyCheckLine.count()).toBe(5);
  });

  test('the database refuses to change the choice', async () => {
    await paid(1);
    await travel('2026-07-06');
    await view();
    const line = await db.monthlyCheckLine.findFirst();
    await expect(db.monthlyCheckLine.delete({ where: { id: line.id } })).rejects.toThrow(/add-only/);
    await expect(db.monthlyCheckLine.update({ where: { id: line.id }, data: { slot: 2 } })).rejects.toThrow(/add-only/);
    await expect(db.monthlyCheckLine.create({ data: { month: '2026-07', slot: 6, payoutLineId: line.payoutLineId } })).rejects.toThrow();
  });
});

describe('approving the payment run', () => {
  const prepared = async () => {
    trusted();
    await readyInJune(w, await partner('CR'));
    await travel('2026-06-06');
    return (await w.fin1.post('/staff/runs').expect(201)).body.id;
  };
  const MARK = 'Payment run approved before the monthly check was finished';

  test('an unfinished check warns and leaves a mark, but does not block', async () => {
    const id = await prepared();
    await tick('BANKS');
    expect((await tick('FILE')).status).toBe(409); // not approved yet
    const { body } = await w.admin.get('/staff/monthly-check/before-paying').expect(200);
    expect(body.unchecked).toHaveLength(6);
    const r = await w.admin.post(`/staff/runs/${id}/approve`).expect(200);
    expect(r.body.unchecked).toEqual(body.unchecked);
    expect(await db.auditLog.count({ where: { action: MARK, entityId: id } })).toBe(1);
    expect(list(await view(), 'FILE')).toMatchObject([{ id, status: 'APPROVED', fileSame: true, approvedById: w.admin.user.id }]);
    expect((await tick('FILE')).status).toBe(200);
    expect((await entries()).length).toBe(1);
  });

  test('a finished check approves without a warning', async () => {
    const id = await prepared();
    await tickAll('FILE');
    expect((await w.admin.post(`/staff/runs/${id}/approve`).expect(200)).body.unchecked).toEqual([]);
    expect(await db.auditLog.count({ where: { action: MARK } })).toBe(0);
  });
});
