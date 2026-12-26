// R-19, R-20, R-23 to R-32, sections 8.2, 10.3 and 12.6.
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { policy } from '../src/config.js';
import { change } from '../src/db.js';
import { addDays, today } from '../src/lib/dates.js';
import { partOf, partOfUp, percentOf, splitShares } from '../src/lib/money.js';
import { pickSample, slowReceipts, workingDays } from '../src/services/moneychecks.js';
import { approveCredit, holdBack, matchPayment, recordLeaving, recordPayment, requestCredit, trustOf } from '../src/services/money.js';
import { agreement, browser, confirmStay, daysAgo, db, entries, forge, invoice, job, joined, owns, partner, PASSWORD, payRun, person, readyInJune, receive, share, travel, trusted, uniquePhone, world } from './helpers.js';

let w;
beforeEach(async () => {
  w = await world();
  policy.monthlyLimit = { NEW: null, VERIFIED: null, TRUSTED: null };
  policy.auditBeforeApproval = false;
});
afterAll(() => db.$disconnect());

const sum = (rows) => rows.reduce((n, r) => n + r.amount, 0);
const credit = async (inv, amount, kind = 'CREDIT_NOTE') => {
  const { body } = await w.fin1.post(`/staff/invoices/${inv.id}/credits`, { amount: amount / 100, reason: 'Agreed with client', kind }).expect(201);
  return w.admin.post(`/staff/credits/${body.id}/approve`).expect(200);
};
let c = 0;
async function past(partnerId, extra = {}) {
  const k = `past${(c += 1)}`;
  const { id: agreementId } = await db.clientAgreement.findFirst();
  const candidate = await db.candidate.create({ data: { code: k, name: k, nameKey: k, dob: new Date('1990-01-01'), phone: k, phoneKey: k, email: k, emailKey: k } });
  return db.application.create({ data: { code: k, candidateId: candidate.id, requirementId: w.job.id, partnerId, agreementId, replacementDays: 90, stage: 'JOINED', joiningDate: new Date(daysAgo(20)), guaranteeEnd: addDays(today(), 70), ...extra } });
}

describe('R-19 slabs', () => {
  test('linked family accounts are counted together, and only a Super Admin links them', async () => {
    const [a, b] = [await partner('FR'), await partner('FR')];
    await share(w, a);
    for (let i = 0; i < 3; i += 1) { await past(a.partner.id); await past(b.partner.id); }
    expect(await joined(w, a, { on: daysAgo(2) })).toMatchObject({ referralBp: 2000 });
    const link = { firstId: a.partner.id, secondId: b.partner.id, reason: 'Husband and wife' };
    await w.fin1.post('/staff/money-checks/families', link).expect(403);
    await w.admin.post('/staff/money-checks/families', { ...link, secondId: a.partner.id }).expect(400);
    await w.admin.post('/staff/money-checks/families', link).expect(201);
    await w.admin.post('/staff/money-checks/families', link).expect(409);
    expect(await joined(w, a, { on: daysAgo(1) })).toMatchObject({ referralBp: 2500 });
    expect((await w.fin1.get('/staff/money-checks/families').expect(200)).body.families[0].partners).toHaveLength(2);
    await w.admin.post(`/staff/money-checks/families/${b.partner.id}/unlink`, { reason: 'Linked by mistake' }).expect(200);
    expect(await db.partner.count({ where: { NOT: { familyId: null } } })).toBe(0);
  });

  test('someone who left early does not count', async () => {
    const p = await partner('FR');
    await share(w, p);
    for (let i = 0; i < 4; i += 1) await past(p.partner.id);
    await past(p.partner.id, { stage: 'LEFT', leftOn: new Date(daysAgo(10)) });
    expect(await joined(w, p, { on: daysAgo(1) })).toMatchObject({ referralBp: 2000 });
    expect(await joined(w, p, { on: daysAgo(1) })).toMatchObject({ referralBp: 2500 });
  });
});

describe('R-20 one reward for one person in 12 months', () => {
  test('two joinings, both unpaid at first: only the first one paid earns', async () => {
    const p = await partner('CR');
    const who = person();
    const a = await joined(w, p, { on: daysAgo(60), who });
    const b = await joined(w, p, { on: daysAgo(5), who, jobId: (await job(w)).id });
    expect(b.referralBp).toBe(2000);
    const [ia, ib] = [await invoice(w, a), await invoice(w, b)];
    await receive(w, ib);
    await receive(w, ia);
    expect(await entries({ kind: 'REFERRAL' })).toMatchObject([{ applicationId: b.id }]);
    expect((await db.application.findUnique({ where: { id: a.id } })).noReferralReason).toMatch(/12 months/);
  });

  test('a joining that earned nothing does not block the next one', async () => {
    const p = await partner('CR');
    const who = person();
    const a = await joined(w, p, { on: daysAgo(60), who });
    await receive(w, await invoice(w, a));
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: daysAgo(30), note: 'Left' }).expect(200);
    expect(await joined(w, p, { on: daysAgo(3), who, jobId: (await job(w)).id })).toMatchObject({ referralBp: 2000 });
  });

  test('money skipped because of an older joining is earned when that one is reversed', async () => {
    const p = await partner('CR');
    const who = person();
    const a = await joined(w, p, { on: daysAgo(60), who });
    const b = await joined(w, p, { on: daysAgo(5), who, jobId: (await job(w)).id });
    await receive(w, await invoice(w, a));
    await receive(w, await invoice(w, b));
    expect(sum(await entries({ applicationId: b.id }))).toBe(0);
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: daysAgo(30), note: 'Left' }).expect(200);
    expect(sum(await entries({ applicationId: a.id }))).toBe(0);
    expect(sum(await entries({ applicationId: b.id }))).toBe(1_999_200);
    expect((await db.application.findUnique({ where: { id: b.id } })).noReferralReason).toBe(null);
  });
});

describe('R-24, R-25, R-28', () => {
  test('someone who left after the period, before the client answered, still earns once the client confirms', async () => {
    const p = await partner('CR');
    const a = await joined(w, p, { on: daysAgo(100) });
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: daysAgo(5), note: 'New job' }).expect(200);
    expect((await w.recruiter.get('/staff/applications').expect(200)).body[0].canConfirm).toBe(true);
    expect((await w.admin.get('/staff/dashboard').expect(200)).body.queues.guarantees).toBe(1);
    await confirmStay(w, a);
    const b = await joined(w, p, { on: daysAgo(100) });
    await w.recruiter.post(`/staff/applications/${b.id}/leave`, { leftOn: daysAgo(50), note: 'New job' }).expect(200);
    await w.recruiter.post(`/staff/applications/${b.id}/guarantee`, { note: 'HR says so' }).expect(409);
  });

  test('a credit note approved before the payment is matched still takes the commission back', async () => {
    const p = await partner('CR');
    const inv = await invoice(w, await joined(w, p));
    await receive(w, inv, { part: 0.5 });
    const second = await receive(w, inv, { part: 0.5, match: false });
    await credit(inv, inv.total / 2, 'SET_OFF');
    expect(await entries({ type: 'CREDIT' })).toEqual([]);
    await w.admin.post(`/staff/payments/${second}/match`).expect(200);
    expect(sum(await entries())).toBe(inv.fee / 2 / 5);
  });

  test('a write-off is only for money still owed; a refund takes commission back', async () => {
    const p = await partner('CR');
    const inv = await invoice(w, await joined(w, p));
    await receive(w, inv, { part: 0.5 });
    await w.fin1.post(`/staff/invoices/${inv.id}/credits`, { amount: inv.total / 100, reason: 'Bad debt', kind: 'WRITE_OFF' }).expect(400);
    await credit(inv, inv.total / 2, 'WRITE_OFF');
    expect(sum(await entries())).toBe(inv.fee / 2 / 5);
    await credit(inv, inv.total / 4, 'REFUND');
    expect(sum(await entries())).toBe(inv.fee / 4 / 5);
  });

  test('money kept back, then refunded, then the person leaves: the partner ends at zero, not below', async () => {
    const p = await partner('CR');
    await db.fraudSignal.create({ data: { code: 'EARLY_LEAVERS', points: 20, partnerId: p.partner.id, evidence: 'x', dedupeKey: 'x' } });
    const a = await joined(w, p, { on: daysAgo(40) });
    const inv = await invoice(w, a);
    const hold = (status) => w.admin.post(`/staff/applications/${a.id}/hold-back`, { partnerId: p.partner.id, reason: 'Risk review' }).expect(status);
    await receive(w, inv, { part: 0.5 });
    await hold(200);
    await hold(409);
    await receive(w, inv, { part: 0.5 });
    await hold(200); // the second part payment can be held too
    expect(sum(await entries({ bucket: 'HELD' }))).toBe(1_999_200 / 5);
    await credit(inv, inv.total);
    for (const bucket of ['MAIN', 'HELD']) expect(sum(await entries({ bucket }))).toBe(0);
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: daysAgo(1), note: 'Left' }).expect(200);
    expect(sum(await entries())).toBe(0);
  });

  test('a partner who left owing money cannot come back with the same PAN', async () => {
    trusted();
    const p = await partner('CR');
    const { inv } = await readyInJune(w, p);
    await travel('2026-06-05');
    await payRun(w, '2026-06-10');
    await credit(inv, inv.total);
    await w.admin.post(`/staff/partners/${p.partner.id}/status`, { status: 'SUSPENDED', note: 'Left' }).expect(200);
    expect((await w.fin1.get('/staff/finance').expect(200)).body.balances[0].ready).toBe(-1_999_200);
    const { decrypt, lookupHash } = await import('../src/lib/crypto.js');
    const pan = decrypt(p.partner.panEnc);
    await db.partner.update({ where: { id: p.partner.id }, data: { panHash: lookupHash('pan', pan) } }); // as the portal saves it
    const again = browser();
    await again.post('/auth/partner/register', { role: 'FR', name: 'New Name', dob: '1990-01-01', phone: uniquePhone(), email: 'again@partner.test', password: PASSWORD, notRelated: true, terms: true }).expect(201);
    await again.put('/partner/profile/tax', { pan }).expect(409);
  });
});

describe('totals never exceed what was collected', () => {
  const rnd = (seed) => () => { seed = (seed * 48_271) % 2_147_483_647; return seed / 2_147_483_647; };

  test('20,000 random splits', () => {
    const r = rnd(7);
    const int = (a, b) => a + Math.floor(r() * (b - a + 1));
    for (let i = 0; i < 20_000; i += 1) {
      const fee = int(1, i % 2 ? 1_000 : 1_600_000_000);
      const total = fee + percentOf(fee, 1800);
      let left = total;
      let [nets, paid] = [0, [0, 0]];
      const rates = [int(1, 5000), int(0, 5000)];
      while (left > 0) {
        const amount = r() < 0.3 ? left : int(1, left);
        left -= amount;
        const net = partOf(fee, amount, total);
        nets += net;
        const parts = splitShares(net, rates, 5000);
        parts.forEach((x, k) => { paid[k] += x; expect(x).toBeGreaterThanOrEqual(0); });
        expect((parts[0] + parts[1]) * 2).toBeLessThanOrEqual(net);
      }
      expect(nets).toBeLessThanOrEqual(fee);
      if (total === fee + percentOf(fee, 1800)) expect(partOf(fee, total, total)).toBe(fee);
      expect((paid[0] + paid[1]) * 2).toBeLessThanOrEqual(fee);
      const refund = int(1, total);
      const back = partOfUp(paid[0], refund, total);
      expect(back).toBeLessThanOrEqual(paid[0]);
      expect(BigInt(paid[0] - back) * BigInt(total)).toBeLessThanOrEqual(BigInt(paid[0]) * BigInt(total - refund));
    }
  });

  test('40 invoices with random payments, matching, credit notes, holds and leaving', async () => {
    const r = rnd(2026);
    const int = (a, b) => a + Math.floor(r() * (b - a + 1));
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await db.fraudSignal.create({ data: { code: 'EARLY_LEAVERS', points: 20, partnerId: cr.partner.id, evidence: 'x', dedupeKey: 'x' } });
    const [ctx, checker] = [{ user: w.fin1.user }, { user: w.admin.user }];
    const said = new Set();
    for (let i = 0; i < 40; i += 1) {
      const rates = { referralBp: int(100, 5000), capBp: int(0, 5000), capLateBp: int(0, 2500) };
      const app = await past(cr.partner.id, { joiningDate: new Date(daysAgo(120)), guaranteeEnd: new Date(daysAgo(30)), capPartnerId: cap.partner.id, capYear: 1, feeBp: 833, offeredCtc: 1, ...rates });
      const fee = int(100, i % 4 ? 20_000_000 : 5_000);
      const gst = percentOf(fee, 1800);
      const inv = await db.clientInvoice.create({ data: { number: `RND-${i}`, clientId: w.client.id, applicationId: app.id, fee, gst, total: fee + gst, invoiceDate: new Date(daysAgo(119)), dueOn: new Date(daysAgo(int(1, 118))), createdById: 'x' } });
      const attempt = async (name, fn) => {
        try { await change(fn); said.add(name); } catch (err) { if (!err.status) throw err; }
      };
      for (let step = 0; step < 12; step += 1) {
        const pick = r();
        if (pick < 0.35) await attempt('pay', (tx) => recordPayment(tx, ctx, inv.id, { received: int(1, r() < 0.3 ? inv.total : Math.ceil(inv.total / 3)), tds: int(0, 20), receivedOn: new Date(daysAgo(int(0, 118))), reference: `R${i}-${step}` }));
        else if (pick < 0.7) {
          const open = await db.clientPayment.findMany({ where: { invoiceId: inv.id, matchedAt: null } });
          if (open.length) await attempt('match', (tx) => matchPayment(tx, checker, open[int(0, open.length - 1)].id));
        } else if (pick < 0.8) await attempt('credit', (tx) => requestCredit(tx, ctx, inv.id, { amount: int(1, inv.total), reason: 'x' }));
        else if (pick < 0.9) {
          const open = await db.creditNote.findFirst({ where: { invoiceId: inv.id, approvedAt: null } });
          if (open) await attempt('approve', (tx) => approveCredit(tx, checker, open.id));
        } else if (pick < 0.96) await attempt('hold', (tx) => holdBack(tx, checker, app.id, cr.partner.id, 'x'));
        else await attempt('leave', (tx) => recordLeaving(tx, ctx, app.id, { leftOn: new Date(daysAgo(int(5, 60))), note: 'x' }));

        const now = await db.clientInvoice.findUnique({ where: { id: inv.id }, include: { payments: true, credits: true } });
        const matched = sum(now.payments.filter((p) => p.matchedAt));
        const kept = Math.min(matched, inv.total - sum(now.credits.filter((x) => x.approvedAt)));
        const rows = await entries({ applicationId: app.id });
        for (const kind of ['REFERRAL', 'CAP']) {
          for (const bucket of ['MAIN', 'HELD']) expect(sum(rows.filter((e) => e.kind === kind && e.bucket === bucket))).toBeGreaterThanOrEqual(0);
          const rate = kind === 'REFERRAL' ? rates.referralBp : Math.max(rates.capBp, rates.capLateBp);
          expect(BigInt(sum(rows.filter((e) => e.kind === kind))) * 10_000n * BigInt(inv.total)).toBeLessThanOrEqual(BigInt(kept) * BigInt(fee) * BigInt(rate) + 10_000n * BigInt(inv.total)); // one paisa, from sharing the 50% pool
        }
        expect(BigInt(sum(rows)) * 2n * BigInt(inv.total)).toBeLessThanOrEqual(BigInt(kept) * BigInt(fee));
        const left = await db.application.findUnique({ where: { id: app.id } });
        if (left.stage === 'LEFT' && left.leftOn < left.guaranteeEnd) expect(sum(rows)).toBe(0);
      }
    }
    expect([...said].sort()).toEqual(['approve', 'credit', 'hold', 'leave', 'match', 'pay']);
  }, 120_000);
});

describe('R-31 the bank against the approved file', () => {
  async function paidRun() {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    await travel('2026-06-05');
    const [payout] = await payRun(w, '2026-06-10');
    return { ...await db.payout.findUnique({ where: { id: payout.id }, include: { bankAccount: true } }) };
  }
  const debits = async () => (await w.fin1.get('/staff/money-checks/debits').expect(200)).body;
  const line = (p, change_ = {}) => { const d = { ref: p.reference, amount: `"${(p.net / 100).toLocaleString('en-IN')}"`, on: '2026-06-10', account: `XXXX${p.bankAccount.last4}`, ...change_ }; return [d.ref, d.amount, d.on, d.account].join(','); };

  test('a debit that agrees clears the payment, and the payer cannot be the one who compares', async () => {
    const p = await paidRun();
    expect((await debits()).missing).toHaveLength(1);
    await w.fin1.post('/staff/money-checks/debits', { rows: line(p) }).expect(409);
    await w.recruiter.post('/staff/money-checks/debits', { rows: line(p) }).expect(403);
    await w.fin2.post('/staff/money-checks/debits', { rows: 'nonsense' }).expect(400);
    await w.fin2.post('/staff/money-checks/debits', { rows: line(p) }).expect(201, { added: 1, known: 0 });
    await w.fin2.post('/staff/money-checks/debits', { rows: line(p) }).expect(201, { added: 0, known: 1 });
    await w.fin2.post('/staff/money-checks/debits', { rows: line(p, { amount: '5' }) }).expect(409);
    const after = await debits();
    expect(after.missing).toEqual([]);
    expect(after.rows).toMatchObject([{ problem: null }]);
  });

  test('another account, another amount and an extra debit are shown until a Super Admin explains them', async () => {
    const p = await paidRun();
    await w.fin2.post('/staff/money-checks/debits', { rows: `${line(p, { account: '50100011112222' })}\nNEFTEXTRA\t42,000.50\t2026-06-10\t5010009999` }).expect(201);
    const { rows } = await debits();
    expect(rows.map((d) => d.problem).sort()).toEqual([expect.stringMatching(/^No approved/), expect.stringMatching(/ending 2222/)].sort());
    const extra = rows.find((d) => d.reference === 'NEFTEXTRA');
    expect(extra.amount).toBe(4_200_050);
    await w.fin2.post(`/staff/money-checks/debits/${extra.id}/explain`, { explanation: 'Office rent' }).expect(403);
    await w.admin.post(`/staff/money-checks/debits/${extra.id}/explain`, { explanation: 'Office rent' }).expect(200);
    await w.admin.post(`/staff/money-checks/debits/${extra.id}/explain`, { explanation: 'Office rent' }).expect(409);
    await expect(db.bankDebit.updateMany({ data: { amount: 1 } })).rejects.toThrow(/locked/);
    expect((await w.admin.get('/staff/dashboard').expect(200)).body.queues.moneyChecks).toBeGreaterThan(0);
  });

  test('a mistyped reference can be tied to its payment', async () => {
    const p = await paidRun();
    await w.fin2.post('/staff/money-checks/debits', { rows: line(p, { ref: 'NEFTRIGHT' }) }).expect(201);
    const [d] = (await debits()).rows;
    await w.admin.post(`/staff/money-checks/debits/${d.id}/explain`, { explanation: 'Reference typed wrongly', payoutId: p.id }).expect(200);
    expect(await debits()).toMatchObject({ missing: [], rows: [{ problem: null }] });
  });
});

describe('R-32 and section 10.3', () => {
  test('the monthly limit is off until set, pays whole joinings that fit, and can be lifted once', async () => {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    await readyInJune(w, p);
    await travel('2026-06-05');
    policy.monthlyLimit.NEW = 2_000_000; // one joining is 19,992
    expect((await w.admin.get('/staff/money-checks').expect(200)).body.over).toMatchObject([{ over: 1_999_200, limit: 2_000_000 }]);
    const { body } = await w.fin1.post('/staff/runs').expect(201);
    expect(body.skipped).toEqual([expect.stringMatching(/above the monthly limit/)]);
    expect(await db.payout.findMany()).toMatchObject([{ gross: 1_999_200 }]);
    const { id } = await db.payout.findFirst();
    await w.fin1.post(`/staff/payouts/${id}/remove`, { reason: 'Start again' }).expect(200);
    await w.fin1.post('/staff/money-checks/waivers', { partnerId: p.partner.id, reason: 'Known for years' }).expect(403);
    await w.admin.post('/staff/money-checks/waivers', { partnerId: p.partner.id, reason: 'Known for years' }).expect(201);
    await w.fin1.post('/staff/runs').expect(201);
    expect(await db.payout.findFirst({ where: { status: 'PREPARED' } })).toMatchObject({ gross: 2 * 1_999_200 });
  });

  test('samples: every new partner, a quarter of verified, a tenth but at least five of trusted', () => {
    const rows = Array.from({ length: 100 }, (_, i) => i);
    expect(pickSample(rows, 'NEW')).toHaveLength(100);
    expect(new Set(pickSample(rows, 'VERIFIED')).size).toBe(25);
    expect(pickSample(rows, 'TRUSTED')).toHaveLength(10);
    expect(pickSample(rows.slice(0, 20), 'TRUSTED')).toHaveLength(5);
    expect(pickSample(rows.slice(0, 2), 'TRUSTED')).toHaveLength(2);
  });

  test('a sampled payment shows what it rests on, and one that fails its check cannot be approved', async () => {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    await travel('2026-06-05');
    const { body: run } = await w.fin1.post('/staff/runs').expect(201);
    const [a] = (await w.fin2.get('/staff/money-checks').expect(200)).body.audits;
    expect(a).toMatchObject({ level: 'NEW', ok: null, flags: ['First payment: phone the partner'] });
    expect(a.lines[0]).toMatchObject({ amount: 1_999_200, receipts: [expect.stringMatching(/^UTR/)] });
    expect(a.lines[0].consentOn && a.lines[0].confirmedOn).toBeTruthy();
    policy.auditBeforeApproval = true;
    await w.admin.post(`/staff/runs/${run.id}/approve`).expect(409);
    await w.fin1.post(`/staff/money-checks/audits/${a.id}`, { ok: 'yes', note: 'All good' }).expect(409); // prepared it
    await w.fin2.post(`/staff/money-checks/audits/${a.id}`, { ok: 'no', note: 'The partner did not answer' }).expect(200);
    policy.auditBeforeApproval = false;
    expect((await w.admin.post(`/staff/runs/${run.id}/approve`).expect(409)).body.error).toMatch(/found a problem/);
    await w.fin1.post(`/staff/payouts/${(await db.payout.findFirst()).id}/remove`, { reason: 'Failed check' }).expect(200);
    await w.fin1.post('/staff/runs').expect(201);
  });

  test('a partner sees what the next level needs, and a confirmed case costs one level', async () => {
    const p = await partner('CR', { verifiedAt: addDays(new Date(), -400) });
    expect((await p.get('/partner/profile').expect(200)).body.trust.next).toEqual({ level: 'VERIFIED', joinings: 3, on: null });
    const bank = await db.partnerBankAccount.findFirst({ where: { partnerId: p.partner.id } });
    const run = await db.payoutRun.create({ data: { number: 'R', runOn: today(), cutoff: today(), preparedById: 'x' } });
    for (let i = 0; i < 10; i += 1) {
      const a = await past(p.partner.id);
      await forge('Payout', () => forge('PayoutLine', () => forge('CommissionEntry', () => db.payout.create({ data: { number: `P${i}`, runId: run.id, partnerId: p.partner.id, bankAccountId: bank.id, gross: 100, gst: 0, tds: 0, net: 100, status: 'PAID', paidById: 'x', paidOn: today(), reference: `P${i}`, lines: { create: { amount: 100, entry: { create: { applicationId: a.id, partnerId: p.partner.id, kind: 'REFERRAL', type: 'EARNED', amount: 100, rateBp: 2000, netFee: 500, receivedOn: today(), holdUntil: today(), idempotencyKey: `k${i}` } } } } } }))));
    }
    expect(await trustOf(db, p.partner)).toMatchObject({ level: 'TRUSTED', holdDays: 0, next: null });
    await db.fraudCase.create({ data: { code: 'FC', partnerId: p.partner.id, status: 'CONFIRMED', decidedAt: new Date() } });
    expect(await trustOf(db, p.partner)).toMatchObject({ level: 'VERIFIED', holdDays: 15, next: { level: 'TRUSTED', joinings: 0 } });
  });
});

describe('alerts and TDS', () => {
  test('45% of the fee or more is shown to the Super Admin', async () => {
    const cap = await partner('CAP');
    await owns(w, cap, daysAgo(200));
    await joined(w, await partner('CR'), { on: daysAgo(5) });
    await agreement(w, { capPlan: 'FLAT', capFlatBp: 2500 });
    await joined(w, await partner('CR'), { on: daysAgo(5) });
    expect((await w.admin.get('/staff/money-checks').expect(200)).body.high).toMatchObject([{ shareBp: 4500, referralBp: 2000, capBp: 2500 }]);
    expect((await w.admin.get('/staff/dashboard').expect(200)).body.queues.moneyChecks).toBe(1);
  });

  test('money recorded late or left unmatched for more than three working days', async () => {
    expect(workingDays(new Date('2026-12-18'), new Date('2026-12-22'))).toBe(2); // Friday to Tuesday
    const inv = await invoice(w, await joined(w, await partner('CR')));
    await receive(w, inv, { part: 0.25, on: daysAgo(0) });
    await receive(w, inv, { part: 0.25, on: daysAgo(20) });
    expect((await w.fin1.get('/staff/money-checks').expect(200)).body.slow).toMatchObject([{ late: workingDays(new Date(daysAgo(20)), today()), waiting: 0 }]);
    await receive(w, inv, { part: 0.25, on: daysAgo(0), match: false });
    expect(await slowReceipts(db, addDays(today(), 1))).toHaveLength(1);
    expect(await slowReceipts(db, addDays(today(), 10))).toHaveLength(2);
  });

  test('the register follows the payments, challans are checked against it, and the export has the full PAN', async () => {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    await travel('2026-06-05');
    await payRun(w, '2026-06-10');
    const tds = async () => (await w.fin1.get('/staff/money-checks/tds?from=2026-04&to=2026-06').expect(200)).body;
    expect(await tds()).toMatchObject({ rows: [{ gross: 1_999_200, rateBp: 200, tds: 39_984 }], months: [{ month: '2026-06', cut: 39_984, left: 39_984, late: false, dueOn: '2026-07-07T00:00:00.000Z' }] });
    await travel('2026-07-08');
    expect((await tds()).months[0].late).toBe(true);
    const challan = { month: '2026-06', amount: '399.84', paidOn: '2026-07-08', number: 'CH0001' };
    await w.fin1.post('/staff/money-checks/tds/challans', { ...challan, amount: '400' }).expect(400);
    await w.fin1.post('/staff/money-checks/tds/challans', challan).expect(201);
    await w.fin1.post('/staff/money-checks/tds/challans', challan).expect(409);
    expect((await tds()).months[0]).toMatchObject({ left: 0, late: true });
    const file = await w.fin1.get('/staff/money-checks/tds/export?from=2026-04&to=2026-06').expect(200);
    expect(file.text).toMatch(/ABCP[A-J]\d{4}K/);
    expect(await db.auditLog.count({ where: { action: 'TDS register downloaded' } })).toBe(1);
    await w.recruiter.get('/staff/money-checks/tds/export').expect(403);
    await w.fin1.get('/staff/money-checks/tds?from=2026-06&to=2026-04').expect(400);
  });
});
