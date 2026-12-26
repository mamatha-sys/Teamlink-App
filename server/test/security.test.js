// Security checks from sections 9.1 and 9.3: who may call what, sign-in, limits, races and odd input.
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { config } from '../src/config.js';
import { toCsv } from '../src/lib/csv.js';
import { addDays } from '../src/lib/dates.js';
import { codeAt, stepNow } from '../src/lib/totp.js';
import { app, browser, consentLink, daysAgo, db, invoice, job, joined, latest, owns, partner, PASSWORD, person, readyInJune, refer, sendToBank, share, staff, travel, trusted, uniquePhone, world } from './helpers.js';

let w;
beforeEach(async () => { w = await world(); });
afterEach(() => { config.rateLimits = false; vi.restoreAllMocks(); });
afterAll(() => db.$disconnect());

const statuses = async (calls) => (await Promise.all(calls)).map((r) => r.status).sort();
const cookieOf = (res, name) => res.headers['set-cookie']?.find((c) => c.startsWith(`${name}=`))?.split(';')[0];

// ---- every route --------------------------------------------------------------------------
// Read from the running app, so a new route cannot be forgotten: it must be added here first.
function routes(stack, prefix = '') {
  return stack.flatMap((l) => {
    if (l.route) return Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${prefix}${l.route.path}`);
    return l.handle?.stack ? routes(l.handle.stack, prefix + (l.rawPath === '/' ? '' : l.rawPath)) : [];
  });
}
const ALL = routes(app.router.stack).filter((r) => r.includes(' /api/'));

const A = 'SUPER_ADMIN'; const R = 'RECRUITER'; const F = 'FINANCE'; const V = 'FRAUD_REVIEWER';
const STAFF = {
  [`${A} ${R} ${F} ${V}`]: ['GET dashboard', 'GET partners', 'GET clients', 'GET jobs', 'GET applications', 'GET applications/:id/history', 'GET files/:id', 'GET disputes', 'GET screening/:id', 'GET name-checks/:partnerId', 'GET partners/:id/connections', 'GET partners/:id/ending'],
  [`${A}`]: ['POST partners/:id/status', 'POST partners/:id/tds', 'POST bank-accounts/:id/decide', 'POST agreements/:id/decide', 'POST clients/:id/notice', 'POST leads/:id/accept', 'POST leads/:id/reject', 'POST jobs/:id/share', 'POST payments/:id/match', 'POST credits/:id/approve', 'POST applications/:id/hold-back', 'POST runs/:id/approve', 'GET users', 'POST users', 'POST users/:id/relatives', 'POST users/:id/reset', 'POST users/:id/status',
    'GET risk/staff-alerts', 'POST risk/staff-alerts/:id/review', 'GET monthly-check/', 'GET monthly-check/before-paying', 'POST monthly-check/:month/:part', 'POST monthly-check/:month/:part/undo', 'POST privacy/requests/:id/erase', 'POST money-checks/waivers', 'POST money-checks/debits/:id/explain',
    'POST money-checks/families', 'POST money-checks/families/:partnerId/unlink', 'POST test-records/:type/:id', 'POST fraud/:id/appeal', 'GET rates', 'POST rates', 'POST rates/:id/decide', 'GET employees', 'POST employees', 'GET endings', 'POST partners/:id/ending', 'POST endings/:id/decide',
    'GET position-reviews', 'POST applications/:id/position-review', 'POST clients/:id/group', 'POST clients/:id/government', 'POST clients/:id/level'],
  [`${A} ${R}`]: ['POST clients', 'GET leads', 'POST leads/:id/progress', 'POST jobs', 'PUT jobs/:id/sharing', 'GET submissions', 'POST submissions/:id/review', 'POST submissions/:id/consent-link', 'POST claims/:id/call', 'POST applications/:id/stage', 'POST applications/:id/join', 'POST applications/:id/guarantee', 'POST applications/:id/leave', 'POST internal-contacts',
    'POST screening/:id/checks', 'POST screening/:id/score', 'GET calls/', 'GET privacy/requests', 'GET privacy/requests/:id/records', 'POST privacy/requests/:id/identity', 'POST privacy/requests/:id/copy', 'POST privacy/requests/:id/correct', 'POST privacy/requests/:id/withdraw',
    'POST privacy/requests/:id/close', 'GET privacy/pages', 'GET privacy/acceptances', 'GET applications/:id/forward', 'POST applications/:id/forward', 'GET clients/:id/care', 'POST clients/:id/kyc', 'POST clients/:id/contact'],
  [`${A} ${F}`]: ['POST partners/:id/pan', 'POST partners/:id/pan-check', 'POST bank-accounts/:id/account', 'POST bank-accounts/:id/check', 'GET finance', 'POST applications/:id/invoice', 'POST invoices/:id/payments', 'POST invoices/:id/credits', 'POST runs', 'GET runs/:id/file', 'POST payouts/:id/pay', 'POST payouts/:id/remove', 'GET reports/:name',
    'POST name-checks/pan/:partnerId', 'POST name-checks/bank/:accountId', 'GET money-checks/', 'POST money-checks/audits/:id', 'GET money-checks/debits', 'POST money-checks/debits', 'GET money-checks/tds', 'GET money-checks/tds/export', 'POST money-checks/tds/challans', 'GET money-checks/families',
    'POST runs/:id/sent', 'POST partners/:id/nominee-bank'],
  [`${A} ${V}`]: ['POST partners/:id/notices', 'POST disputes/:id/resolve', 'GET fraud', 'POST fraud/:id/decide', 'GET audit', 'POST audit/verify', 'POST risk/scan', 'GET problem-reports', 'POST problem-reports/:id/contact', 'POST problem-reports/:id/answer', 'GET fraud/:id/options', 'POST partners/:id/connections', 'POST connections/:id/end'],
  [`${A} ${R} ${F}`]: ['POST clients/:id/agreements'],
};
// Roles, and whether TeamLink must have verified the partner first: any = no, once = yes, but also while on hold.
const PARTNER = {
  'CAP FR CR CORP any': ['GET profile', 'POST profile/photo', 'PUT profile/tax', 'POST profile/bank', 'GET home', 'POST notices/:id/reply', 'GET disputes', 'GET nominee', 'PUT nominee', 'GET conduct', 'POST connections', 'POST declaration', 'POST decisions/:id/appeal'],
  'CAP FR CR CORP once': ['POST disputes', 'POST disputes/:id/appeal', 'GET earnings'],
  'FR CR CORP': ['GET jobs', 'GET jobs/:id', 'POST referrals', 'GET referrals'],
  FR: ['GET screening/', 'POST screening/:id'],
  CAP: ['POST leads', 'GET leads', 'GET invoices', 'POST invoices/:id/follow-ups'],
};
const OPEN = ['GET health', 'GET public/company', 'GET public/verify/:code', 'GET public/consent/:token', 'POST public/consent/:token', 'GET public/refer/:code', 'POST public/refer/:code', 'POST public/report', 'GET public/pages/:slug', 'POST public/consent/:token/code', 'POST your-data/', 'POST auth/partner/register', 'POST auth/partner/password/forgot', 'POST auth/partner/password/reset', 'POST auth/:area/login'];
const OWN_LOGIN = ['GET auth/:area/me', 'POST auth/:area/logout', 'POST auth/:area/code', 'POST auth/:area/two-step/start', 'POST auth/:area/two-step/confirm', 'POST auth/:area/password'];

const table = (map, area) => Object.entries(map).flatMap(([who, list]) => list.map((r) => [r.replace(' ', ` /api/${area}/`), who.split(' ')]));
const staffRoutes = table(STAFF, 'staff');
const partnerRoutes = table(PARTNER, 'partner');
const call = (b, route) => { const [m, p] = route.replace(/:\w+/g, 'none').split(' '); return b[m.toLowerCase()](p.slice(4), {}); };

describe('every API route', () => {
  test('is listed here with the people who may call it', () => {
    const listed = [...staffRoutes, ...partnerRoutes].map(([r]) => r).concat([...OPEN, ...OWN_LOGIN].map((r) => r.replace(' ', ' /api/')));
    expect(ALL.filter((r) => !listed.includes(r)), 'new routes: say who may call them').toEqual([]);
    expect(listed.filter((r) => !ALL.includes(r)), 'listed, but not in the app').toEqual([]);
  });

  test('refuses someone who is signed out, unless it is a public page', async () => {
    const nobody = browser();
    for (const r of ALL.filter((x) => !OPEN.includes(x.replace('/api/', '')))) {
      for (const area of r.includes(':area') ? ['staff', 'partner'] : ['']) expect([r, (await call(nobody, r.replace(':area', area))).status]).toEqual([r, 401]);
    }
  });

  test('refuses a change that did not come from the portal', async () => {
    for (const r of ALL.filter((x) => !x.startsWith('GET'))) {
      const [m, p] = r.replace(/:\w+/g, 'none').split(' ');
      expect([r, (await request(app)[m.toLowerCase()](p).send({})).status]).toEqual([r, 403]);
    }
  });

  test('checks the staff role', async () => {
    const people = { [A]: w.admin, [R]: w.recruiter, [F]: w.fin1, [V]: w.fraud };
    for (const [r, roles] of staffRoutes) {
      for (const [role, b] of Object.entries(people)) {
        const { status, body } = await call(b, r);
        if (roles.includes(role)) expect([r, role, status < 500 && ![401, 403].includes(status)]).toEqual([r, role, true]);
        else expect([r, role, status, body.error]).toEqual([r, role, 403, 'Your role does not include this action.']);
      }
    }
  });

  test('checks the partner type and that the partner is verified, and never opens the staff area', async () => {
    const people = [];
    for (const role of ['CAP', 'FR', 'CR', 'CORP']) for (const status of ['ACTIVE', 'PENDING', 'SUSPENDED']) people.push([role, status, await partner(role, { status })]);
    for (const [role, state, b] of people) {
      for (const [r, roles] of partnerRoutes) {
        const { status } = await call(b, r);
        const may = roles.includes(role) && (roles.includes('any') || state === 'ACTIVE' || (roles.includes('once') && state === 'SUSPENDED'));
        expect([r, role, state, status < 500 && ![401, 403].includes(status)]).toEqual([r, role, state, may]);
      }
      for (const [r] of staffRoutes) expect([r, role, (await call(b, r)).status]).toEqual([r, role, 401]);
    }
  }, 60_000);
});

describe("another partner's records", () => {
  test('cannot be read or changed by using their ids', async () => {
    const [a, b, capA, capB] = [await partner('FR'), await partner('FR'), await partner('CAP'), await partner('CAP')];
    await share(w, a);
    await owns(w, capA, '2025-01-01');
    const inv = await invoice(w, await joined(w, a, { on: daysAgo(20) }));
    await refer(w, a, person({ name: 'Secret Person' })).expect(201);
    const sub = await latest();
    await db.submission.update({ where: { id: sub.id }, data: { outcome: 'DUPLICATE' } });
    const notice = await db.partnerNotice.create({ data: { partnerId: a.partner.id, text: 'Private notice text', replyBy: new Date() } });
    const dispute = await db.dispute.create({ data: { code: 'DSP-X', partnerId: a.partner.id, submissionId: sub.id, reason: 'Private dispute reason', status: 'REJECTED', resolvedAt: new Date() } });
    const lead = await db.clientLead.create({ data: { code: 'LEAD-X', partnerId: capA.partner.id, companyName: 'Private Company', nameKey: 'private', contactName: 'x', phone: 'x', phoneKey: 'x', relationship: 'x', status: 'REJECTED' } });

    await b.post(`/partner/notices/${notice.id}/reply`, { reply: 'Not mine at all' }).expect(404);
    await b.post(`/partner/disputes/${dispute.id}/appeal`, { appeal: 'Not mine at all' }).expect(404);
    await b.post('/partner/disputes', { submissionId: sub.id, reason: 'Not mine at all' }).expect(404);
    await capB.post('/partner/disputes', { leadId: lead.id, reason: 'Not mine at all' }).expect(404);
    await capB.post(`/partner/invoices/${inv.id}/follow-ups`, { how: 'CALL', outcome: 'Not mine at all' }).expect(404);
    await refer(w, b).expect(404); // the job was shared with the other partner only
    await b.get(`/partner/jobs/${w.job.id}`).expect(404);
    for (const who of [b, capB]) {
      for (const [r, roles] of partnerRoutes.filter(([x]) => x.startsWith('GET') && !x.includes(':'))) {
        if (!roles.includes(who.partner.role)) continue;
        const { text } = await call(who, r).expect(200);
        for (const s of ['Secret Person', 'Private', a.partner.id, a.partner.code, capA.partner.code, inv.number, sub.id]) expect([r, text.includes(s)]).toEqual([r, false]);
      }
    }
  });

  test('an FR never gets a full PAN back, and staff who may not see a PAN do not get it inside the GSTIN', async () => {
    const p = await partner('FR', { status: 'PENDING' });
    await p.put('/partner/profile/tax', { pan: 'ABCPK1234L', gstin: '36ABCPK1234L1Z5' }).expect(200);
    for (const s of [w.recruiter, w.fraud, w.fin1]) expect((await s.get('/staff/partners').expect(200)).text).not.toContain('ABCPK1234L');
    expect((await w.fraud.get('/staff/audit').expect(200)).text).not.toContain('ABCPK1234L');
    expect((await w.fin1.post(`/staff/partners/${p.partner.id}/pan`).expect(200)).body).toEqual({ pan: 'ABCPK1234L', gstin: '36ABCPK1234L1Z5' });
  });

  test('fraud alerts stay with fraud reviewers, and Finance does not see candidate contacts', async () => {
    const p = await partner('CR');
    await joined(w, p, { who: person({ phone: '9812345678', email: 'only.hr@mail.test' }) });
    await db.fraudSignal.create({ data: { code: 'STAFF_ACCOUNT', points: 40, partnerId: p.partner.id, evidence: 'Account of employee X', dedupeKey: 'x' } });
    for (const s of [w.recruiter, w.fin1]) expect((await s.get('/staff/dashboard').expect(200)).text).not.toContain('Account of employee X');
    expect((await w.fraud.get('/staff/dashboard').expect(200)).text).toContain('Account of employee X');
    const seen = (await w.fin1.get('/staff/applications').expect(200)).text;
    expect(seen).not.toContain('9812345678');
    expect(seen).not.toContain('only.hr@mail.test');
    expect((await w.recruiter.get('/staff/applications').expect(200)).text).toContain('9812345678');
  });
});

// ---- signing in ------------------------------------------------------------------------------
describe('signing in', () => {
  test('a new session starts at the password and again at the code; older cookies stop working', async () => {
    const s = await staff(R);
    await db.user.update({ where: { id: s.user.id }, data: { mfaLastStep: null } });
    const go = (path, cookie, body) => request(app).post(`/api/auth/staff${path}`).set('x-teamlink', '1').set('Cookie', cookie).send(body);
    const me = (cookie) => request(app).get('/api/auth/staff/me').set('Cookie', cookie);
    const planted = 'tl_staff=planted-by-someone-else';
    const first = cookieOf(await go('/login', planted, { email: s.user.email, password: PASSWORD }).expect(200), 'tl_staff');
    expect(first).not.toBe(planted);
    await me(planted).expect(401);
    const second = cookieOf(await go('/code', first, { code: codeAt(s.secret, stepNow()) }).expect(200), 'tl_staff');
    expect(second).toBeTruthy();
    await me(first).expect(401);
    await me(second).expect(200);
    const third = cookieOf(await go('/password', second, { current: PASSWORD, next: 'another long one 9' }).expect(200), 'tl_staff');
    await me(second).expect(401);
    const fourth = cookieOf(await go('/login', third, { email: s.user.email, password: 'another long one 9' }).expect(200), 'tl_staff');
    await me(third).expect(401); // signing in again on one browser ends the session it had
    await go('/logout', fourth, {}).expect(200);
    await me(fourth).expect(401);
  });

  test('cookies cannot be read by scripts or sent from another site', async () => {
    const p = await partner('FR');
    const { headers } = await browser().post('/auth/partner/login', { email: p.user.email, password: PASSWORD }).expect(200);
    for (const c of headers['set-cookie']) expect(c).toMatch(/HttpOnly; SameSite=Strict/);
  });

  test('a wrong password, an unknown email and a locked login all look the same', async () => {
    const p = await partner('FR');
    const tries = async (email) => { const out = []; for (let i = 0; i < 7; i += 1) { const r = await browser().post('/auth/partner/login', { email, password: 'wrong' }); out.push([r.status, r.body.error]); } return out; };
    expect(await tries(p.user.email)).toEqual(await tries('nobody@partner.test'));
    await browser().post('/auth/partner/login', { email: p.user.email, password: PASSWORD }).expect(401); // locked, even for the right one
  });

  test('many guesses at the same moment still get only five answers', async () => {
    const p = await partner('FR');
    const guess = (password) => browser().post('/auth/partner/login', { email: p.user.email, password });
    const wrong = Array.from({ length: 12 }, (_, i) => guess(`wrong ${i}`));
    await Promise.all(wrong);
    const u = await db.user.findUnique({ where: { id: p.user.id } });
    expect(u.lockedUntil > new Date()).toBe(true);
    expect(u.failedLogins).toBe(0);
    expect(await db.auditLog.count({ where: { action: 'Login locked' } })).toBe(1);
  });

  test('one code cannot open two sessions, and code guesses at the same moment are all counted', async () => {
    const s = await staff(F);
    const next = codeAt(s.secret, stepNow() + 1);
    const tabs = await Promise.all([1, 2, 3, 4].map(async () => { const b = browser(); await b.post('/auth/staff/login', { email: s.user.email, password: PASSWORD }).expect(200); return b; }));
    expect(await statuses(tabs.map((b) => b.post('/auth/staff/code', { code: next })))).toEqual([200, 400, 400, 400]);

    const g = browser();
    await g.post('/auth/staff/login', { email: s.user.email, password: PASSWORD }).expect(200);
    const bad = codeAt(s.secret, stepNow() + 1) === '000000' ? '000001' : '000000';
    const got = await statuses(Array.from({ length: 12 }, () => g.post('/auth/staff/code', { code: bad })));
    expect(got.filter((x) => x === 400).length).toBeLessThanOrEqual(5);
    expect(got).toContain(423);
  });

  test('a stolen partner session cannot be used to guess the password', async () => {
    const p = await partner('FR');
    const bank = { holder: 'Me', account: '123456789012', accountAgain: '123456789012', ifsc: 'HDFC0001234' };
    for (let i = 0; i < 5; i += 1) await p.post('/partner/profile/bank', { ...bank, password: 'wrong' }).expect(400);
    await p.post('/partner/profile/bank', { ...bank, password: PASSWORD }).expect(423);
    await p.post('/auth/partner/two-step/start', { password: PASSWORD }).expect(423);
    await p.post('/auth/partner/password', { current: PASSWORD, next: 'another long one 9' }).expect(423);
  });

  test('registering says the same thing for an employee and for an existing partner', async () => {
    const p = await partner('FR');
    const mine = uniquePhone();
    await staff(R, { phoneKey: mine });
    const form = { role: 'FR', name: 'New Person', dob: '1992-02-02', email: 'new.person@mail.test', password: 'long enough 1', terms: true, notRelated: true };
    const a = await browser().post('/auth/partner/register', { ...form, phone: p.partner.phone });
    const b = await browser().post('/auth/partner/register', { ...form, phone: mine });
    expect([a.status, a.body]).toEqual([b.status, b.body]);
    expect(a.status).toBe(403);
  });
});

describe('staff password and two-step reset', () => {
  test('needs the Super Admin\'s own password and a reason, and ends the old login completely', async () => {
    const id = w.fin1.user.id;
    await w.admin.post(`/staff/users/${id}/reset`, {}).expect(400);
    await w.admin.post(`/staff/users/${id}/reset`, { password: 'wrong', reason: 'Lost their phone' }).expect(400);
    await w.admin.post('/staff/users', { name: 'New Person', email: 'n@teamlink.test', phone: uniquePhone(), role: F }).expect(400);
    await w.fin1.get('/staff/finance').expect(200);
    await w.admin.post(`/staff/users/${w.admin.user.id}/reset`, { password: PASSWORD, reason: 'My own login' }).expect(409);
    const { body } = await w.admin.post(`/staff/users/${id}/reset`, { password: PASSWORD, reason: 'Lost their phone' }).expect(200);
    expect((await db.auditLog.findFirst({ orderBy: { seq: 'desc' } })).detail).toContain('Lost their phone');

    await w.fin1.get('/staff/finance').expect(401);
    await browser().post('/auth/staff/login', { email: w.fin1.user.email, password: PASSWORD }).expect(401);
    const b = browser();
    const login = await b.post('/auth/staff/login', { email: w.fin1.user.email, password: body.temporaryPassword }).expect(200);
    expect(login.body.step).toBe('password');
    await b.get('/staff/finance').expect(403);
    await b.post('/auth/staff/password', { current: body.temporaryPassword, next: 'my new secret 77' }).expect(200);
    await b.get('/staff/finance').expect(403); // two-step sign-in must be set up again
    const { body: setup } = await b.post('/auth/staff/two-step/start', { password: 'my new secret 77' }).expect(200);
    await b.post('/auth/staff/two-step/confirm', { code: codeAt(setup.secret, stepNow()) }).expect(200);
    await b.get('/staff/finance').expect(200);
  });

  test('a temporary password stops working after 3 days', async () => {
    const add = async (n) => (await w.admin.post('/staff/users', { name: `New ${n}`, email: `t${n}@teamlink.test`, phone: uniquePhone(), role: R, password: PASSWORD }).expect(201)).body.temporaryPassword;
    const [one, two] = [await add(1), await add(2)];
    const reset = (await w.admin.post(`/staff/users/${w.fin2.user.id}/reset`, { password: PASSWORD, reason: 'Forgot it' }).expect(200)).body.temporaryPassword;
    const login = (email, password) => browser().post('/auth/staff/login', { email, password });
    await travel(addDays(new Date(), 2));
    await login('t1@teamlink.test', one).expect(200);
    await travel(addDays(new Date(), 2));
    await login('t2@teamlink.test', two).expect(403);
    await login(w.fin2.user.email, reset).expect(403);
  });

  test('a login that was switched off keeps no session', async () => {
    await w.admin.post(`/staff/users/${w.recruiter.user.id}/status`, { status: 'DISABLED' }).expect(200);
    await w.recruiter.get('/auth/staff/me').expect(401);
    await browser().post('/auth/staff/login', { email: w.recruiter.user.email, password: PASSWORD }).expect(403);
  });
});

// ---- limits -----------------------------------------------------------------------------------------
describe('limits', () => {
  test('R-34: a partner opens at most 30 job details a day', async () => {
    const p = await partner('CR');
    const jobs = [];
    for (let i = 0; i < 31; i += 1) jobs.push(await job(w, { description: `Hidden detail ${i}` }));
    expect((await p.get('/partner/jobs').expect(200)).text).not.toContain('Hidden detail');
    expect((await browser().get(`/public/refer/${p.partner.referralCode}`).expect(200)).text).not.toContain('Hidden detail');
    const open = (j) => p.get(`/partner/jobs/${j.id}`);
    expect((await open(jobs[0]).expect(200)).body.description).toBe('Hidden detail 0');
    await open(jobs[0]).expect(200); // the same job again does not count
    expect(await statuses(jobs.slice(1).map(open))).toEqual([...Array(29).fill(200), 429]);
    await (await partner('CR')).get(`/partner/jobs/${jobs[30].id}`).expect(200);
    await db.$executeRaw`UPDATE "DetailView" SET "day" = "day" - 1`; // the next day
    await open(jobs[30]).expect(200);
  });

  test('sign-in is limited by address, and a partner is limited by account from any address', async () => {
    config.rateLimits = true;
    const b = browser();
    for (let i = 0; i < 20; i += 1) await b.post('/auth/partner/login', { email: `x${i}@mail.test`, password: 'x' }).expect(401);
    await b.post('/auth/partner/login', { email: 'x@mail.test', password: 'x' }).expect(429);
    config.rateLimits = false;
    const p = await partner('CAP');
    config.rateLimits = true;
    const cookie = cookieOf(await browser().post('/auth/partner/login', { email: p.user.email, password: PASSWORD }).expect(200), 'tl_partner');
    const send = (path, i) => request(app)[path.endsWith('tax') ? 'put' : 'post'](`/api/partner/${path}`).set('x-teamlink', '1').set('Cookie', cookie).set('x-forwarded-for', `10.200.0.${i}`).send({});
    for (let i = 0; i < 30; i += 1) await send('leads', i).expect(400);
    await send('leads', 99).expect(429);
    for (let i = 0; i < 10; i += 1) await send('profile/tax', i).expect(409);
    await send('profile/tax', 99).expect(429);
  });
});

// ---- money, twice at once ----------------------------------------------------------------------------
describe('two people pressing the same button', () => {
  test('money is recorded, matched, credited, approved and paid only once', async () => {
    trusted();
    const p = await partner('CR');
    await travel('2026-03-01');
    const a = await joined(w, p, { on: '2026-03-01' });
    const five = (f) => [1, 2, 3, 4, 5].map(f);
    const once = (ok) => [ok, 409, 409, 409, 409];
    expect(await statuses(five(() => w.fin1.post(`/staff/applications/${a.id}/invoice`, { invoiceDate: '2026-03-01' })))).toEqual(once(201));
    const inv = await db.clientInvoice.findFirst();
    const pay = (n) => w.fin1.post(`/staff/invoices/${inv.id}/payments`, { received: inv.total / 100, receivedOn: '2026-03-01', reference: `UTR-RACE-${n}` });
    expect(await statuses(five(pay))).toEqual([201, 400, 400, 400, 400]); // nothing more is due
    const row = await db.clientPayment.findFirst();
    expect(await statuses(five(() => w.admin.post(`/staff/payments/${row.id}/match`)))).toEqual(once(200));
    expect(await db.commissionEntry.count()).toBe(1);

    const { body: credit } = await w.fin1.post(`/staff/invoices/${inv.id}/credits`, { amount: 100, reason: 'Rounding' }).expect(201);
    expect(await statuses(five(() => w.admin.post(`/staff/credits/${credit.id}/approve`)))).toEqual(once(200));
    expect(await db.commissionEntry.count({ where: { type: 'CREDIT' } })).toBe(1);

    await travel('2026-05-30');
    await w.recruiter.post(`/staff/applications/${a.id}/guarantee`, { note: 'HR confirmed by email' }).expect(200);
    await travel('2026-06-05');
    expect(await statuses(five((n) => (n % 2 ? w.fin1 : w.fin2).post('/staff/runs')))).toEqual(once(201));
    const run = await db.payoutRun.findFirst({ include: { payouts: true } });
    expect(await statuses(five(() => w.admin.post(`/staff/runs/${run.id}/approve`)))).toEqual(once(200));
    await travel('2026-06-10');
    await sendToBank(w, run.id);
    const got = await statuses(five((n) => (n % 2 ? w.fin1 : w.fin2).post(`/staff/payouts/${run.payouts[0].id}/pay`, { paidOn: '2026-06-10', reference: `NEFT-RACE-${n}` })));
    expect(got).toEqual(once(200));
    expect(await db.payout.count({ where: { status: 'PAID' } })).toBe(1);
    expect((await w.admin.post('/staff/audit/verify').expect(200)).body.ok).toBe(true);
  });

  test('paying and taking out the same payout at once leaves one result', async () => {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    await travel('2026-06-05');
    const { body } = await w.fin1.post('/staff/runs').expect(201);
    await w.admin.post(`/staff/runs/${body.id}/approve`).expect(200);
    await travel('2026-06-10');
    const { id } = await db.payout.findFirst();
    expect(await statuses([w.fin1.post(`/staff/payouts/${id}/pay`, { paidOn: '2026-06-10', reference: 'NEFT-X' }), w.fin2.post(`/staff/payouts/${id}/remove`, { reason: 'Changed our mind' })])).toEqual([200, 409]);
    const after = await db.payout.findUnique({ where: { id }, include: { lines: true } });
    expect(after.lines.every((l) => l.active === (after.status === 'PAID'))).toBe(true);
  });
});

// ---- input, output and headers ---------------------------------------------------------------------------
describe('odd input', () => {
  test('never causes a server error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = await partner('CR');
    const n = browser();
    const inv = await invoice(w, await joined(w, p, { on: daysAgo(20) }));
    const raw = (path, body, type = 'application/json') => request(app).post(`/api${path}`).set('x-teamlink', '1').set('Content-Type', type).send(body);
    const got = {
      nulInAddress: n.get('/public/verify/%00'), badPercent: n.get('/public/verify/%E0%A4%A'), nulInSearch: w.fraud.get('/staff/audit?q=%00'), nulInToken: n.get('/public/consent/%00'),
      nulInText: p.post('/partner/disputes', { submissionId: 'x\0', reason: 'long enough reason' }), nulInName: w.admin.post('/staff/clients', { name: 'Bad\0Name' }), nulInList: w.admin.put(`/staff/jobs/${w.job.id}/sharing`, { partnerIds: ['\0'], openToAll: true, status: 'OPEN' }),
      nulInForm: n.post(`/public/refer/${p.partner.referralCode}`, { jobId: w.job.id, ...person({ city: 'Hyd\0' }), consent: true }, Buffer.from('%PDF-1.4 x')),
      halfLetter: w.admin.post('/staff/clients', { name: 'Half \ud800 letter' }), hugePage: w.fraud.get('/staff/audit?before=1e30'), minusPage: w.fraud.get('/staff/audit?before=-1e30'), partPage: w.fraud.get('/staff/audit?before=1.5'), listSearch: w.fraud.get('/staff/audit?q=a&q=b'), objectSearch: w.fraud.get('/staff/audit?q[contains]=a'),
      loginObject: n.post('/auth/staff/login', { email: { contains: '@' }, password: { not: '' } }), loginList: n.post('/auth/staff/login', ['a', 'b']), brokenJson: raw('/auth/staff/login', '{"email":'), justNull: raw('/auth/staff/login', 'null'), notJson: raw('/auth/staff/login', 'email=a', 'text/plain'),
      deep: raw('/auth/staff/login', `{"email":${'['.repeat(40_000)}${']'.repeat(40_000)}}`), huge: raw('/auth/staff/login', JSON.stringify({ email: 'x'.repeat(200_000) })), oddReport: w.fin1.get('/staff/reports/constructor'), proto: w.fin1.get('/staff/reports/__proto__'),
      tinyMoney: w.fin1.post(`/staff/invoices/${inv.id}/payments`, { received: 0.001, receivedOn: daysAgo(1), reference: 'UTRTINY' }), bigMoney: w.fin1.post(`/staff/invoices/${inv.id}/payments`, { received: '1e999', receivedOn: daysAgo(1), reference: 'UTRBIG' }), minusMoney: w.fin1.post(`/staff/invoices/${inv.id}/payments`, { received: -5, receivedOn: daysAgo(1), reference: 'UTRMINUS' }),
      listMoney: w.fin1.post(`/staff/invoices/${inv.id}/payments`, { received: [1], receivedOn: ['2026-01-01'], reference: { a: 1 } }), farDate: w.fin1.post(`/staff/invoices/${inv.id}/payments`, { received: 1, receivedOn: '0000-01-01', reference: 'UTRFAR' }), codeList: w.fin1.post('/auth/staff/two-step/start', { password: ['a'] }),
    };
    const seen = {};
    for (const [k, r] of Object.entries(got)) seen[k] = (await r).status;
    expect(Object.entries(seen).filter(([, s]) => s >= 500)).toEqual([]);
    expect(seen).toMatchObject({ nulInText: 400, nulInName: 400, nulInForm: 400, tinyMoney: 400, bigMoney: 400, minusMoney: 400, huge: 413, brokenJson: 400 });
    expect(log).not.toHaveBeenCalled();
  });
});

describe('what goes out', () => {
  test('a cell that could run as a formula is kept as text', () => {
    for (const bad of ['=1+1', '+1', '-1', '@SUM(A1)', '\t=1', '\r=1', '\n=1', ' =1', '＝1+1', '＋1', '－1', '＠x']) {
      const cell = toCsv([{ a: bad }]).split('\r\n').slice(1).join('\r\n').replace(/^"/, '');
      expect([bad, cell.startsWith("'")]).toEqual([bad, true]);
    }
    expect(toCsv([{ a: 'x;=1', b: 'x\t=1' }])).toContain('"x;=1","x\t=1"');
    expect(toCsv([{ a: -5, b: 'Ravi' }])).toContain('-5,Ravi');
  });

  test('a partner name typed as a formula is harmless in the report, and every report opened is recorded', async () => {
    await partner('FR', { name: '=HYPERLINK("http://x","y")' });
    const { text } = await w.fin1.get('/staff/reports/partners?format=csv').expect(200);
    expect(text).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    await w.fin1.get('/staff/reports/partners').expect(200);
    expect(await db.auditLog.count({ where: { entity: 'Report' } })).toBe(2);
  });

  test('every answer carries the protective headers', async () => {
    for (const path of ['/public/company', '/staff/users', '/none']) {
      const { headers: h } = await browser().get(path);
      const csp = h['content-security-policy'];
      for (const rule of ["default-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'"]) expect(csp).toContain(rule);
      expect(csp).not.toMatch(/script-src[^;]*unsafe/);
      expect(h).toMatchObject({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store', 'permissions-policy': expect.stringContaining('camera=()') });
      expect(h['strict-transport-security']).toMatch(/max-age=\d{8}/);
      expect(h['x-powered-by']).toBeUndefined();
      expect(h['access-control-allow-origin']).toBeUndefined();
    }
  });

  test('a database error reaches neither the caller nor the log with personal data in it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = await db.user.create({ data: { name: 'Private Name', email: 'private@mail.test', role: 'FR', passwordHash: 'private-hash' } }).catch((e) => e);
    expect(err.message).toContain('private'); // the database quotes the whole row
    vi.spyOn(db.user, 'findMany').mockRejectedValue(err);
    const { body } = await w.admin.get('/staff/users').expect(500);
    expect(body).toEqual({ error: 'Something went wrong. Please try again.' });
    const line = log.mock.calls.flat().map((x) => x?.stack ?? String(x)).join(' ');
    expect(line).toMatch(/Prisma/);
    expect(line).toMatch(/\.js:\d+/);
    expect(line).not.toMatch(/private/i);
  });

  test('no list for staff or partners contains a password, a two-step secret or a consent token', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const token = (await consentLink(w, (await latest()).id)).split('/').pop();
    const { tokenHash } = await db.consentRequest.findFirst();
    const secrets = ['passwordHash', 'mfaSecret', 'accountEnc', 'accountHash', 'panEnc', 'panHash', 'bankHash', '$2b$', token, tokenHash];
    for (const [b, list] of [[w.admin, staffRoutes], [p, partnerRoutes]]) {
      for (const [r] of list.filter(([x]) => x.startsWith('GET') && !x.includes(':'))) {
        const { text } = await call(b, r);
        for (const s of secrets) expect([r, s, text.includes(s)]).toEqual([r, s, false]);
      }
    }
  });

  test('the public referral page does not tell a stranger whom TeamLink knows', async () => {
    const p = await partner('CR');
    await db.internalContact.create({ data: { phoneKey: '9876501234', lastContactOn: new Date() } });
    const apply = (who) => browser().post(`/public/refer/${p.partner.referralCode}`, { jobId: w.job.id, ...who, consent: true });
    const fresh = person();
    const answers = [await apply(fresh), await apply(person({ phone: '9876501234' })), await apply(fresh), await apply(person({ phone: p.partner.phone }))];
    expect(answers.map((r) => [r.status, r.body])).toEqual(Array(4).fill([201, { ok: true }]));
    expect(await db.submission.count({ where: { outcome: 'WAITING' } })).toBe(1);
  });
});
