import { beforeEach, describe, expect, test } from 'vitest';
import { policy } from '../src/config.js';
import { change } from '../src/db.js';
import { jobs, runJob } from '../src/jobs.js';
import { audit } from '../src/lib/audit.js';
import { addDays, today } from '../src/lib/dates.js';
import { outsideHours, scanOutcomes } from '../src/services/signals-outcome.js';
import { agreement, db, forge, owns, partner, uniquePhone, world } from './helpers.js';

let w;
let terms;
let n = 0;
beforeEach(async () => { w = await world(); terms = await db.clientAgreement.findFirst(); });

const ago = (days) => addDays(today(), -days);
// An application in its final state; the normal steps have their own tests.
async function app(p, stage, { by, ...extra } = {}) {
  const phone = uniquePhone();
  const code = `X${(n += 1)}`;
  const c = await db.candidate.create({ data: { code: `C${code}`, name: code, nameKey: code, dob: new Date('1995-01-01'), phone, phoneKey: phone, email: `${code}@mail.test`, emailKey: `${code}@mail.test` } });
  const events = [{ to: stage === 'REJECTED' ? 'REJECTED' : 'SELECTED', actorId: by?.user.id }];
  return db.application.create({ data: { code, candidateId: c.id, requirementId: w.job.id, partnerId: p.partner.id, stage, agreementId: terms.id, replacementDays: 90, events: { create: events }, ...extra } });
}
const apps = async (p, stage, count, extra) => { for (let i = 0; i < count; i += 1) await app(p, stage, extra); };
const codes = async (p) => (await db.fraudSignal.findMany({ where: { partnerId: p.partner.id } })).map((s) => s.code);
const others = async (count = 3) => { const list = []; for (let i = 0; i < count; i += 1) list.push(await partner('CR')); return list; };

describe('partner signals', () => {
  test('selection far above other partners, only with enough candidates', async () => {
    const [good, small] = [await partner('CR'), await partner('CR')];
    for (const p of await others()) { await apps(p, 'SELECTED', 1); await apps(p, 'REJECTED', 7); }
    await apps(good, 'SELECTED', 9);
    await apps(small, 'SELECTED', 5);
    await scanOutcomes();
    expect(await codes(good)).toEqual([]);
    await app(good, 'REJECTED');
    await scanOutcomes();
    expect(await codes(good)).toEqual(['HIGH_SELECTION']);
    expect(await codes(small)).toEqual([]);
    expect(await db.fraudSignal.findFirst()).toMatchObject({ points: 15, evidence: expect.stringContaining('9 of 10 candidates were selected (90%)') });
  });

  test('people leaving soon after the replacement period; early and much later exits do not count', async () => {
    const [bad, fine] = [await partner('CR'), await partner('CR')];
    const guaranteeEnd = ago(60);
    await app(bad, 'LEFT', { guaranteeEnd, leftOn: guaranteeEnd });
    await app(bad, 'LEFT', { guaranteeEnd, leftOn: ago(30) });
    for (const leftOn of [ago(61), ago(29), ago(28)]) await app(bad, 'LEFT', { guaranteeEnd, leftOn });
    await scanOutcomes();
    expect(await codes(bad)).toEqual([]);
    await app(bad, 'LEFT', { guaranteeEnd, leftOn: ago(45) });
    for (let i = 0; i < 3; i += 1) await app(fine, 'LEFT', { guaranteeEnd, leftOn: ago(50) });
    await apps(fine, 'JOINED', 8, { guaranteeEnd });
    await scanOutcomes();
    expect(await codes(bad)).toEqual(['LATE_LEAVERS']);
    expect(await codes(fine)).toEqual([]); // 3 of 11
    expect((await db.fraudSignal.findFirst()).evidence).toMatch(/^3 of 5 people/);
  });

  test('joinings that reached a slab by a few days', async () => {
    const [edge, steady] = [await partner('FR'), await partner('FR')];
    const join = (p, day) => app(p, 'JOINED', { joiningDate: ago(day), tier: 'SOURCING' });
    // 5 joinings 89 days before the next three: two days later the slab would be gone.
    for (let i = 0; i < 5; i += 1) await join(edge, 99);
    for (let i = 0; i < 5; i += 1) await join(steady, 60);
    for (let i = 0; i < 2; i += 1) { await join(edge, 10); await join(steady, 10); }
    await scanOutcomes();
    expect(await codes(edge)).toEqual([]);
    await join(edge, 10);
    await join(steady, 10);
    await scanOutcomes();
    expect(await codes(edge)).toEqual(['EDGE_BUNCHING']);
    expect(await codes(steady)).toEqual([]);
  });

  test("joinings just before a client partner's rate drops, and client money just before it counts as late", async () => {
    const cap = await partner('CAP');
    const cr = await partner('CR');
    terms = await agreement(w, { capPlan: 'STEP' });
    const start = new Date(ago(9));
    start.setUTCFullYear(start.getUTCFullYear() - 1); // the second year began 9 days ago
    await owns(w, cap, start);
    const made = [];
    for (let i = 0; i < 3; i += 1) made.push(await app(cr, 'JOINED', { joiningDate: ago(10), capPartnerId: cap.partner.id, capYear: 1 }));
    await scanOutcomes();
    expect(await codes(cap)).toEqual(['EDGE_BUNCHING']);
    expect((await db.fraudSignal.findFirst()).evidence).toBe('3 of 3 joinings at a yearly rate were within 3 days of losing the better rate');
    await db.fraudSignal.deleteMany();
    await forge('Application', () => db.application.updateMany({ data: { joiningDate: ago(9), capYear: 2 } }));
    for (const [i, a] of made.entries()) {
      await db.clientInvoice.create({ data: { number: `I${i}`, clientId: w.client.id, applicationId: a.id, fee: 100, gst: 18, total: 118, invoiceDate: ago(140), dueOn: ago(100), createdById: w.fin1.user.id, payments: { create: { amount: 118, receivedOn: ago(10 + i), reference: `R${i}`, recordedById: w.fin1.user.id } } } });
    }
    await scanOutcomes();
    expect((await db.fraudSignal.findFirst()).evidence).toBe('3 of 3 client payments after the due date were within 3 days of losing the better rate');
  });

  test('a large first payment to a new account, once', async () => {
    const pay = async (p, gross, extra = {}) => {
      const bank = await db.partnerBankAccount.findFirst({ where: { partnerId: p.partner.id } });
      const run = await db.payoutRun.create({ data: { number: `RUN${(n += 1)}`, runOn: today(), cutoff: today(), status: 'CANCELLED', preparedById: w.fin1.user.id } });
      return forge('Payout', () => db.payout.create({ data: { number: `PAY${n}`, runId: run.id, partnerId: p.partner.id, bankAccountId: bank.id, gross, gst: 0, tds: 0, net: gross, ...extra } }));
    };
    const [big, small, old, second] = [await partner('CR'), await partner('CR'), await partner('CR', { verifiedAt: ago(400) }), await partner('CR')];
    await pay(big, 10_000_000);
    await pay(small, 9_999_999);
    await pay(old, 50_000_000);
    await pay(second, 100, { createdAt: ago(31) });
    await pay(second, 50_000_000);
    expect(await scanOutcomes()).toBe(1);
    expect(await codes(big)).toEqual(['BIG_FIRST_PAYOUT']);
    await db.fraudSignal.updateMany({ data: { createdAt: ago(200) } });
    expect(await scanOutcomes()).toBe(0);
  });
});

describe('staff signals', () => {
  test("one employee alone on a partner's candidates: only Super Admins see it", async () => {
    const [p, q] = [await partner('CR'), await partner('CR')];
    const second = await db.user.create({ data: { name: 'Second Recruiter', email: 'second@teamlink.test', role: 'RECRUITER', passwordHash: 'x' } });
    await apps(p, 'REJECTED', 8, { by: w.recruiter });
    await scanOutcomes();
    expect(await db.staffAlert.count()).toBe(0); // nobody to compare with
    await apps(q, 'REJECTED', 4, { by: w.recruiter });
    await apps(q, 'REJECTED', 4, { by: { user: second } });
    await scanOutcomes();
    expect(await db.staffAlert.findMany()).toMatchObject([{ code: 'SAME_HANDLER', points: 20, userId: w.recruiter.user.id, partnerId: p.partner.id }]);
    expect(await db.fraudSignal.count()).toBe(0);

    await w.recruiter.get('/staff/risk/staff-alerts').expect(403);
    await w.fraud.get('/staff/risk/staff-alerts').expect(403);
    await w.recruiter.post('/staff/risk/scan').expect(403);
    expect(JSON.stringify((await w.fraud.get('/staff/audit').expect(200)).body)).not.toMatch(/Handled 8|alone/);
    expect((await w.recruiter.get('/staff/dashboard').expect(200)).body.queues.staffAlerts).toBeUndefined();
    expect((await w.admin.get('/staff/dashboard').expect(200)).body.queues.staffAlerts).toBe(1);
    const [a] = (await w.admin.get('/staff/risk/staff-alerts').expect(200)).body;
    expect(a).toMatchObject({ employee: { name: w.recruiter.user.name }, evidence: expect.stringContaining('8 of 8') });
    await w.admin.post(`/staff/risk/staff-alerts/${a.id}/review`, { note: 'Asked them, only recruiter for nurses' }).expect(200);
    await w.admin.post(`/staff/risk/staff-alerts/${a.id}/review`, { note: 'Asked them again' }).expect(409);
    expect((await w.admin.get('/staff/dashboard')).body.queues.staffAlerts).toBe(0);
  });

  test('someone who handles nearly everyone is not reported', async () => {
    for (const p of await others(2)) await apps(p, 'REJECTED', 8, { by: w.recruiter });
    await scanOutcomes();
    expect(await db.staffAlert.count()).toBe(0);
  });

  test('approvals at night or on Sunday, in India time; a new alert needs new approvals', async () => {
    // 1 January 2027 is a Friday. India is 5 h 30 min ahead of UTC.
    expect(['2027-01-01T03:29:00Z', '2027-01-01T03:30:00Z', '2027-01-01T13:29:00Z', '2027-01-01T13:30:00Z', '2027-01-03T06:00:00Z', '2027-01-02T18:29:00Z'].map((t) => outsideHours(new Date(t)))).toEqual([true, false, false, true, true, true]);
    const approve = (days, action = 'Payment run approved', who = w.admin) => db.auditLog.create({ data: { at: new Date(ago(days).getTime() + 17 * 3_600_000), actorId: who.user.id, actorName: who.user.name, action, entity: 'PayoutRun', prevHash: 'x', hash: `h${(n += 1)}` } });
    await approve(5);
    await approve(4);
    await approve(3, 'Payment run prepared');
    await scanOutcomes();
    expect(await db.staffAlert.count()).toBe(0);
    await approve(2, 'Credit note approved');
    await scanOutcomes();
    await scanOutcomes();
    expect(await db.staffAlert.findMany()).toMatchObject([{ code: 'OFF_HOURS', points: 5, userId: w.admin.user.id, evidence: expect.stringMatching(/^3 approvals.*at 22:30/) }]);

    // It is about this Super Admin, so they cannot see or close it.
    expect((await w.admin.get('/staff/risk/staff-alerts').expect(200)).body).toEqual([]);
    expect((await w.admin.get('/staff/dashboard')).body.queues.staffAlerts).toBe(0);
    const { id } = await db.staffAlert.findFirst();
    await w.admin.post(`/staff/risk/staff-alerts/${id}/review`, { note: 'Nothing to see' }).expect(404);
    await expect(db.staffAlert.update({ where: { id }, data: { reviewedById: w.admin.user.id } })).rejects.toThrow(/other_person/);

    await db.staffAlert.updateMany({ data: { createdAt: ago(4) } });
    await scanOutcomes();
    expect(await db.staffAlert.count()).toBe(1);
  });
});

describe('repeating', () => {
  test('the button and a repeated or simultaneous scan never add the same alert twice', async () => {
    const p = await partner('CR');
    for (let i = 0; i < 3; i += 1) await app(p, 'LEFT', { guaranteeEnd: ago(60), leftOn: ago(50) });
    const found = await Promise.all([1, 2, 3].map(async () => (await w.fraud.post('/staff/risk/scan').expect(200)).body.found));
    expect(found.sort()).toEqual([0, 0, 1]);
    expect((await w.fraud.post('/staff/audit/verify')).body.ok).toBe(true);
    expect((await w.fraud.get('/staff/fraud').expect(200)).body.signals).toMatchObject([{ title: 'Many people left soon after the replacement period', points: 20 }]);
    // The old alert stopped counting, and the facts are still true.
    await db.fraudSignal.updateMany({ data: { createdAt: addDays(new Date(), -policy.scoreDays - 1), dedupeKey: 'old' } });
    expect(await scanOutcomes()).toBe(1);
  });

  test('two strong enough signals open a case; a suspended partner gets no more', async () => {
    const [p, stopped] = [await partner('CR'), await partner('CR', { status: 'SUSPENDED' })];
    await db.fraudSignal.create({ data: { code: 'BANK_CHANGED', points: 35, partnerId: p.partner.id, evidence: 'x', dedupeKey: 'x' } });
    for (const who of [p, stopped]) for (let i = 0; i < 3; i += 1) await app(who, 'LEFT', { guaranteeEnd: ago(60), leftOn: ago(50) });
    await scanOutcomes();
    expect(await db.fraudCase.findMany()).toMatchObject([{ partnerId: p.partner.id, status: 'OPEN' }]);
    expect(await codes(stopped)).toEqual([]);
  });

  test('a daily job runs once across servers, and again after a failure', async () => {
    let runs = 0;
    const job = { name: 'test', hour: 0, run: async () => { runs += 1; await new Promise((r) => { setTimeout(r, 200); }); } };
    expect((await Promise.all([runJob(job), runJob(job), runJob(job)])).filter(Boolean)).toHaveLength(1);
    expect(await runJob(job)).toBe(false);
    expect(runs).toBe(1);
    await db.jobRun.updateMany({ data: { day: ago(1) } });
    expect(await runJob(job)).toBe(true);
    expect(await runJob({ ...job, name: 'late', hour: 24 })).toBe(false);
    await expect(runJob({ ...job, name: 'broken', run: () => { throw new Error('no'); } })).rejects.toThrow('no');
    expect(await runJob({ ...job, name: 'broken' })).toBe(true);
    for (const each of jobs) expect(await runJob({ ...each, hour: 0 }), each.name).toBe(true);
    await change((tx) => audit(tx, {}, 'x', 'x')); // the write lock is free again
  });
});
