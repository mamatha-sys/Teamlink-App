// R-21: TeamLink places a recruiter's candidate with another client. R-26: one fee, one commission.
import { beforeEach, describe, expect, test } from 'vitest';
import { agreed, agreement, checked, confirmStay, consentLink, browser, daysAgo, db, entries, invoice, job, joined, latest, partner, payRun, pdf, person, readyInJune, receive, selected, share, staff, travel, trusted, world } from './helpers.js';

let w;
let other; // another client, with its own job
beforeEach(async () => {
  w = await world();
  const client = await db.client.create({ data: { code: 'CLI-U', name: 'Orbit Labs Pvt Ltd', nameKey: 'orbit labs' } });
  other = { ...w, client };
  await agreement(other);
  other.job = await job(other, { title: 'Accountant' });
});

const forward = (a, jobId = other.job.id) => w.recruiter.post(`/staff/applications/${a.id}/forward`, { jobId, note: 'Good fit for this role' });
async function forwarded(a, jobId) {
  const { body } = await forward(a, jobId).expect(201);
  await browser().post(await consentLink(w, body.id), { agree: true }).expect(200);
  return (await latest()).application;
}
async function join(a, on, extra = {}) {
  await w.recruiter.post(`/staff/applications/${a.id}/join`, { joiningDate: on, offeredCtc: 1_200_000, ...extra }, pdf).expect(200);
  return db.application.findUnique({ where: { id: a.id } });
}
const move = async (a, to) => { if (to === 'INTERVIEW') await checked(w, a); await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to, checked: true, note: 'Documents seen' }).expect(200); };
async function recruiterSends({ shortlist = true, role = 'FR', by } = {}) {
  const p = by ?? await partner(role);
  if (role !== 'CR') await share(w, p);
  const a = await agreed(w, p);
  const claim = await db.ownershipClaim.findFirst({ where: { subjectId: a.candidateId } });
  await w.recruiter.post(`/staff/claims/${claim.id}/call`, { result: 'CONFIRMED', note: 'Knows the partner' }).expect(200);
  await move(a, 'SCREENING');
  if (shortlist) await move(a, 'INTERVIEW');
  await move(a, 'REJECTED');
  return { p, a };
}

describe('R-21: put forward to another client', () => {
  test('a shortlisted recruiter earns 25% of the fee collected, and nothing else is theirs', async () => {
    const p = await partner('FR');
    await travel('2026-03-01');
    const { a } = await recruiterSends({ by: p });
    const f = await forwarded(a);
    expect(f).toMatchObject({ forwarded: true, candidateId: a.candidateId });
    expect(await db.ownershipClaim.count({ where: { NOT: { partnerId: p.partner.id } } })).toBe(0);
    await selected2(f);
    await travel('2026-05-30'); // day 90
    expect((await w.recruiter.get(`/staff/applications/${f.id}/forward`)).body.credit).toMatchObject({ decided: false, bp: 2500, partner: { code: p.partner.code } });
    const j = await join(f, '2026-05-30');
    expect(j).toMatchObject({ creditPartnerId: p.partner.id, referralBp: 2500, tier: null });
    await receive(w, await invoice(w, j), { on: '2026-05-30', part: 0.5 });
    // fee 8.33% of 12 lakh = 99,960; half was paid; 25% of 49,980
    expect(await entries()).toMatchObject([{ partnerId: p.partner.id, kind: 'REFERRAL', rateBp: 2500, netFee: 4_998_000, amount: 1_249_500 }]);
    expect((await p.get('/partner/home').expect(200)).body.stages.JOINED).toBeUndefined();
    expect((await p.get('/partner/earnings')).body.entries).toHaveLength(1);
  });
  const selected2 = async (f) => { for (const to of ['SCREENING', 'INTERVIEW', 'SELECTED']) await move(f, to); };

  test('no credit on day 91, without a shortlist, or for someone who is not a freelance recruiter', async () => {
    for (const [options, on, why] of [[{}, '2026-05-31', /more than 90 days/], [{ shortlist: false }, '2026-03-10', /No client had shortlisted/], [{ role: 'CR' }, '2026-03-10', /No freelance recruiter/]]) {
      await travel('2026-03-01');
      const { a } = await recruiterSends(options);
      const f = await forwarded(a, (await job(other, { title: `Role ${on} ${options.role}` })).id);
      await selected2(f);
      await travel(on);
      const j = await join(f, on);
      expect(j).toMatchObject({ referralBp: 0, creditPartnerId: null });
      expect(j.noReferralReason).toMatch(why);
      await receive(w, await invoice(w, j), { on });
    }
    expect(await entries()).toHaveLength(0);
  });

  test('the candidate is asked again, for the named client, and a no costs the recruiter nothing', async () => {
    const { p, a } = await recruiterSends();
    const { body } = await forward(a).expect(201);
    expect(await db.application.count()).toBe(1);
    const link = await consentLink(w, body.id);
    expect((await browser().get(link)).body).toMatchObject({ forwardTo: 'Orbit Labs Pvt Ltd', job: 'Accountant' });
    await browser().post(link, { agree: false }).expect(200);
    expect(await db.application.count()).toBe(1);
    expect(await db.fraudSignal.count()).toBe(0);
    expect((await p.get('/partner/referrals')).body).toHaveLength(1);
  });

  test('refused: the same client, a job already asked about, before the call, while employed, and other roles', async () => {
    const { a } = await recruiterSends();
    await forward(a, (await job(w)).id).expect(409);
    await forward(a).expect(201);
    await forward(a).expect(409);
    await w.fin1.post(`/staff/applications/${a.id}/forward`, { jobId: other.job.id, note: 'Good fit' }).expect(403);
    const p = await partner('CR');
    const b = await agreed(w, p);
    expect((await forward(b).expect(409)).body.error).toMatch(/Call the candidate/);
    await selected(w, b);
    await join(b, daysAgo(1));
    expect((await forward(b).expect(409)).body.error).toMatch(/working for a client/);
  });

  test('TeamLink is not listed as a partner and cannot be looked up as one', async () => {
    const { a } = await recruiterSends();
    await forwarded(a);
    expect((await w.admin.get('/staff/partners')).body.map((x) => x.code)).not.toContain('TEAMLINK');
    expect((await w.admin.get('/staff/reports/partners')).body.map((x) => x.Code)).not.toContain('TEAMLINK');
    await browser().get('/public/verify/TEAMLINK').expect(404);
    expect((await w.recruiter.get('/staff/applications')).body.find((x) => x.partner.code === 'TEAMLINK')).toMatchObject({ claim: null, stage: 'NEW' });
  });

  test('the 50% cap reduces the recruiter and the client partner together', async () => {
    const cap = await partner('CAP');
    await agreement(other, { capPlan: 'FLAT', capFlatBp: 3000, capDisclosure: true });
    await db.ownershipClaim.create({ data: { subjectType: 'CLIENT', subjectId: other.client.id, partnerId: cap.partner.id, status: 'ACTIVE', clockStart: new Date('2026-01-01'), endsAt: new Date('2036-01-01') } });
    await travel('2026-03-01');
    const { a } = await recruiterSends();
    const f = await forwarded(a);
    await selected2(f);
    await receive(w, await invoice(w, await join(f, '2026-03-01')), { on: '2026-03-01' });
    const rows = await entries();
    expect(rows).toHaveLength(2);
    expect(rows.reduce((n, e) => n + e.amount, 0)).toBe(4_998_000);
    expect(rows.find((e) => e.kind === 'REFERRAL').amount).toBe(2_271_818); // 25 of 55 parts
  });

  test('R-20: one reward in 12 months, whichever client pays first', async () => {
    const p = await partner('FR');
    await share(w, p);
    await travel('2026-01-01');
    const a = await joined(w, p, { on: '2026-01-01' });
    const inv = await invoice(w, a);
    await travel('2026-04-02');
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: '2026-04-01', note: 'Moved city' }).expect(200);
    await travel('2026-03-31');
    const f = await forwarded(a);
    await selected2(f);
    const b = await join(f, '2026-03-31');
    expect(b.referralBp).toBe(2500);
    await receive(w, inv, { on: '2026-03-31' });
    await receive(w, await invoice(w, b), { on: '2026-03-31' });
    expect(await entries()).toMatchObject([{ applicationId: a.id }]);
    expect((await db.application.findUnique({ where: { id: b.id } })).noReferralReason).toMatch(/Already rewarded/);
  });
});

describe('R-26: one fee, one commission', () => {
  test('a replacement put forward by TeamLink pays its recruiter once, and the first recruiter nothing', async () => {
    trusted();
    const first = await partner('CR');
    await travel('2026-03-01');
    const a = await joined(w, first, { on: '2026-03-01' });
    const inv = await invoice(w, a);
    await receive(w, inv, { on: '2026-03-01' });
    // someone shortlisted by the other client replaces them
    const fr = await partner('FR');
    await share(other, fr);
    const b = await agreed(other, fr, person(), other.job.id);
    await selected(w, b);
    const f = await forwarded(b, w.job.id);
    for (const to of ['SCREENING', 'INTERVIEW', 'SELECTED']) await move(f, to);
    await travel('2026-04-01');
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: '2026-04-01', note: 'Left' }).expect(200);
    const r = await join(f, '2026-04-01', { replacementFor: a.id });
    await w.fin1.post(`/staff/applications/${r.id}/invoice`, { invoiceDate: '2026-04-01' }).expect(409);
    const net = Object.groupBy(await entries(), (e) => e.partnerId);
    expect(net[first.partner.id].reduce((n, e) => n + e.amount, 0)).toBe(0);
    expect(net[fr.partner.id]).toMatchObject([{ applicationId: r.id, amount: 2_499_000 }]);
    expect((await w.admin.get('/staff/position-reviews')).body).toHaveLength(0);
  });

  // The first person stays past the replacement period and leaves; the same seat is filled again.
  async function refill(jobId, on = '2026-06-10') {
    trusted();
    const [p, q] = [await partner('CR'), await partner('CR')];
    const { a } = await readyInJune(w, p);
    await travel('2026-06-01');
    await w.recruiter.post(`/staff/applications/${a.id}/leave`, { leftOn: '2026-06-01', note: 'Left after the period' }).expect(200);
    await travel(on);
    const b = await joined(w, q, { on, jobId });
    await receive(w, await invoice(w, b), { on });
    return { p, q, a, b };
  }
  const state = async (x) => (await w.fin1.get('/staff/finance')).body.entries.filter((e) => e.applicationId === x.id).map((e) => [e.state, ...e.reasons]);
  const review = (who, x, approve) => who.post(`/staff/applications/${x.id}/position-review`, { approve, note: 'Checked with the client' });

  test('a second commission within six months waits for a Super Admin, then is paid once', async () => {
    const { q, b, a } = await refill();
    await travel('2026-10-05');
    await confirmStay(w, b);
    expect(await state(b)).toEqual([['WAITING', 'SECOND']]);
    expect(await state(a)).toEqual([['READY']]);
    expect((await q.get('/partner/earnings')).body.entries[0].reasons).toEqual(['REVIEW']);
    expect((await w.admin.get('/staff/position-reviews')).body).toMatchObject([{ id: b.id, earlier: { code: a.code }, mine: false }]);
    expect((await w.admin.get('/staff/dashboard')).body.queues.positions).toBe(1);
    await review(w.fin1, b, true).expect(403);
    await review(w.admin, a, true).expect(409);
    await review(w.admin, b, true).expect(200);
    await review(w.admin, b, false).expect(409);
    expect(await state(b)).toEqual([['READY']]);
    expect(await payRun(w, '2026-10-10')).toHaveLength(2);
  });

  test('refusing cancels it, and later client money earns nothing', async () => {
    trusted();
    const { b } = await refill();
    await review(w.admin, b, false).expect(200);
    expect((await state(b)).map((x) => x[0])).toEqual(['CANCELLED', 'CANCELLED']);
    const before = await db.commissionEntry.count();
    const { earnFromInvoice } = await import('../src/services/money.js');
    await db.$transaction(async (tx) => earnFromInvoice(tx, { user: w.admin.user }, (await tx.clientInvoice.findFirst({ where: { applicationId: b.id } })).id));
    expect(await db.commissionEntry.count()).toBe(before);
  });

  test('a new job with the same title at the same client is the same position; other titles and later joinings are not', async () => {
    const { b } = await refill((await job(w, { title: 'SALES  manager' })).id);
    expect((await w.admin.get('/staff/position-reviews')).body.map((x) => x.id)).toEqual([b.id]);
    w = await world();
    await refill((await job(w, { title: 'Accountant' })).id);
    expect((await w.admin.get('/staff/position-reviews')).body).toEqual([]);
    w = await world();
    await refill(undefined, '2026-09-01'); // six months after 1 March
    expect((await w.admin.get('/staff/position-reviews')).body).toEqual([]);
  });

  test('joinings that fill the openings need no review, one more does, and whoever recorded it cannot decide', async () => {
    const j = await job(w, { openings: 2 });
    const p = await partner('CR');
    await joined(w, p, { on: daysAgo(3), jobId: j.id });
    await joined(w, p, { on: daysAgo(2), jobId: j.id });
    expect((await w.admin.get('/staff/position-reviews')).body).toEqual([]);
    const c = await agreed(w, p, person(), j.id);
    await selected(w, c);
    const boss = await staff('SUPER_ADMIN');
    await boss.post(`/staff/applications/${c.id}/join`, { joiningDate: daysAgo(1), offeredCtc: 1_200_000 }, pdf).expect(200);
    expect((await boss.get('/staff/position-reviews')).body).toMatchObject([{ id: c.id, mine: true }]);
    await review(boss, c, true).expect(409);
    await review(w.admin, c, true).expect(200);
  });
});
