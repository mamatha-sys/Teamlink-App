import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { config, policy } from '../src/config.js';
import { sendSms } from '../src/lib/sms.js';
import { addDays } from '../src/lib/dates.js';
import { browser, db, latest, partner, PASSWORD, person, refer, share, travel, uniquePhone, world } from './helpers.js';

// A pretend SMS provider on this computer.
const sent = [];
let answer = 200;
const provider = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => { sent.push({ raw, headers: req.headers, ...(req.headers['content-type'] === 'application/json' ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw))) }); res.statusCode = answer; res.end(raw); });
});
const original = { ...config.sms };
beforeAll(() => new Promise((done) => { provider.listen(0, '127.0.0.1', done); }));
afterAll(() => { Object.assign(config.sms, original); provider.close(); });

let w;
let fr;
beforeEach(async () => {
  w = await world();
  fr = await partner('FR');
  await share(w, fr);
  sent.length = 0;
  answer = 200;
  Object.assign(config.sms, original, { url: `http://127.0.0.1:${provider.address().port}/send`, authHeader: 'authkey: secret-1', templates: { CODE: 'T-CODE', LINK: 'T-LINK' } });
});

const later = (minutes) => travel(new Date(Date.now() + minutes * 60_000));
const codeIn = (m) => m.message.match(/\b\d{6}\b/)[0];
const lastCode = () => codeIn(sent.at(-1));
const other = (code) => (code === '111111' ? '222222' : '111111');
const pathIn = (m) => `/public/consent/${m.message.match(/\/consent\/([\w-]+)/)[1]}`;
const form = (extra = {}) => ({ role: 'FR', name: 'Ravi Teja', dob: '1992-02-02', phone: uniquePhone(), email: 'ravi@mail.test', password: 'long enough 1', terms: true, notRelated: true, ...extra });

describe('the provider', () => {
  test('gets the number, text, template and sign-in header, as JSON or a form', async () => {
    await sendSms({ to: '9876543210', text: 'Say "hi" {to}', kind: 'CODE' });
    expect(sent[0]).toMatchObject({ to: '919876543210', message: 'Say "hi" {to}', template_id: 'T-CODE', headers: { authkey: 'secret-1' } });
    Object.assign(config.sms, { form: true, body: { mobile: '{phone}', msg: '{text}', sender: 'TMLINK' } });
    await sendSms({ to: '9876543210', text: 'A & B', kind: 'LINK' });
    expect(sent[1]).toMatchObject({ mobile: '9876543210', msg: 'A & B', sender: 'TMLINK' });
  });

  test('development prints the message, production never does', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    Object.assign(config.sms, { url: null, log: true });
    await sendSms({ to: '9876543210', text: 'Code 123456', kind: 'CODE' });
    expect(log).toHaveBeenCalledWith('[SMS to 9876543210] Code 123456');
    log.mockClear();
    config.production = true;
    try { await expect(sendSms({ to: '9876543210', text: 'Code 123456', kind: 'CODE' })).rejects.toThrow(); } finally { config.production = false; }
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  test('without one, everything works as before', async () => {
    Object.assign(config.sms, original);
    await browser().post('/auth/partner/register', form()).expect(201);
    await refer(w, fr).expect(201);
    const { body } = await w.recruiter.post(`/staff/submissions/${(await latest()).id}/consent-link`).expect(200);
    expect(body.url).toContain('/consent/');
    const path = `/public/consent/${body.url.split('/').pop()}`;
    expect((await browser().get(path).expect(200)).body.needsCode).toBe(false);
    await browser().post(path, { agree: true }).expect(200);
    await browser().post('/auth/partner/password/forgot', { email: fr.user.email }).expect(409);
    await fr.post('/partner/profile/bank', bank('50100011112222')).expect(201);
    expect(sent).toHaveLength(0);
  });
});

describe('registration', () => {
  test('needs the code from the phone, once, and the code stays secret', async () => {
    const log = vi.spyOn(console, 'log');
    const error = vi.spyOn(console, 'error');
    const b = browser();
    const f = form();
    const first = await b.post('/auth/partner/register', f).expect(202);
    expect(first.body).toEqual({ codeSent: true, to: f.phone.slice(-4) });
    expect(await db.partner.findFirst({ where: { phoneKey: f.phone } })).toBeNull();
    const code = lastCode();
    expect(sent.at(-1)).toMatchObject({ to: `91${f.phone}`, template_id: 'T-CODE' });
    expect(JSON.stringify([await db.smsMessage.findMany(), await db.auditLog.findMany(), log.mock.calls, error.mock.calls], (k, v) => (['at', 'createdAt', 'expiresAt', 'hash', 'prevHash', 'codeHash', 'id', 'entityId', 'deviceId'].includes(k) ? undefined : v))).not.toContain(code);
    await b.post('/auth/partner/register', { ...f, code: other(code) }).expect(400);
    await b.post('/auth/partner/register', { ...f, phone: uniquePhone(), code }).expect(400); // another phone
    await b.post('/auth/partner/register', { ...f, code }).expect(201);
    expect((await db.partner.findFirst({ where: { phoneKey: f.phone } })).phoneVerifiedAt).not.toBeNull();
    log.mockRestore(); error.mockRestore();
  });

  test('a code ends after 10 minutes, or 5 wrong tries', async () => {
    const b = browser();
    const f = form();
    await b.post('/auth/partner/register', f).expect(202);
    await later(11);
    await b.post('/auth/partner/register', { ...f, code: lastCode() }).expect(400);
    await b.post('/auth/partner/register', f).expect(202);
    const code = lastCode();
    for (let i = 0; i < policy.sms.codeTries; i += 1) await b.post('/auth/partner/register', { ...f, code: other(code) }).expect(400);
    await b.post('/auth/partner/register', { ...f, code }).expect(400);
  });

  test('sending is limited by minute, phone, device, address and day', async () => {
    const b = browser();
    const f = form();
    await b.post('/auth/partner/register', f).expect(202);
    await b.post('/auth/partner/register', f).expect(429);
    for (let i = 1; i < policy.sms.codesPerPhone; i += 1) { await later(2); await b.post('/auth/partner/register', f).expect(202); }
    await later(2);
    await browser().post('/auth/partner/register', f).expect(429); // from anywhere
    for (let i = policy.sms.codesPerPhone; i < policy.sms.openPerDevice; i += 1) await b.post('/auth/partner/register', form()).expect(202);
    await b.post('/auth/partner/register', form()).expect(429); // this device
    const { ip } = await db.smsMessage.findFirst();
    await db.smsMessage.createMany({ data: Array.from({ length: policy.sms.openPerIp - policy.sms.openPerDevice }, () => ({ purpose: 'PASSWORD', phoneKey: uniquePhone(), subject: 'x', ip, createdAt: new Date() })) });
    await browser(b.ip).post('/auth/partner/register', form()).expect(429); // this address
    await browser().post('/auth/partner/register', form()).expect(202);
    await later(25 * 60);
    await b.post('/auth/partner/register', f).expect(202);
  });

  test('strangers can use only half of the day, so consent links still go out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    config.sms.dailyLimit = 4;
    await browser().post('/auth/partner/register', form()).expect(202);
    await browser().post('/auth/partner/register', form()).expect(202);
    await browser().post('/auth/partner/register', form()).expect(429);
    await refer(w, fr).expect(201);
    expect(sent.at(-1).template_id).toBe('T-LINK');
    expect(warn).toHaveBeenCalled();
    expect(await db.auditLog.count({ where: { action: 'SMS limit nearly reached' } })).toBeGreaterThan(0);
    warn.mockRestore();
  });

  test('a message the provider refuses can be asked for again at once', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const b = browser();
    const f = form();
    answer = 500;
    await b.post('/auth/partner/register', f).expect(502);
    const code = lastCode();
    expect(JSON.stringify(error.mock.calls)).not.toContain(code);
    await b.post('/auth/partner/register', { ...f, code }).expect(400);
    answer = 200;
    await b.post('/auth/partner/register', f).expect(202);
    await b.post('/auth/partner/register', { ...f, code: lastCode() }).expect(201);
    error.mockRestore();
  });
});

describe('candidate consent', () => {
  test('the link goes by SMS, and yes needs the code from that phone', async () => {
    const who = person({ name: 'Win Cash At evil.example' });
    await refer(w, fr, who).expect(201);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: `91${who.phone}`, template_id: 'T-LINK' });
    expect(sent[0].message).toContain('never asks candidates for money');
    expect(sent[0].message).not.toContain('evil');
    const path = pathIn(sent[0]);
    const c = browser();
    expect((await c.get(path).expect(200)).body.needsCode).toBe(true);
    await c.post(path, { agree: true }).expect(400);
    expect((await c.post(`${path}/code`).expect(200)).body).toEqual({ codeSent: true, to: who.phone.slice(-4) });
    const code = lastCode();
    await c.post(path, { agree: true, code: other(code) }).expect(400);
    expect((await latest()).outcome).toBe('WAITING');
    await c.post(path, { agree: true, code }).expect(200);
    expect((await latest()).outcome).toBe('ACCEPTED');
    const request = await db.consentRequest.findFirst();
    expect(await db.smsMessage.findFirst({ where: { subject: request.id, NOT: { usedAt: null } } })).not.toBeNull(); // the record of the code
    await c.post(`${path}/code`).expect(409);
    await c.post(path, { agree: false }).expect(200); // changing their mind needs no code
  });

  test("one candidate's code does not work on another's link", async () => {
    await refer(w, fr).expect(201);
    const a = pathIn(sent.at(-1));
    await refer(w, fr).expect(201);
    const b = pathIn(sent.at(-1));
    await browser().post(`${a}/code`).expect(200);
    const code = lastCode();
    await browser().post(b, { agree: true, code }).expect(400);
    await browser().post(b, { agree: false }).expect(200); // no code needed to refuse
    await browser().post(a, { agree: true, code }).expect(200);
  });

  test('staff do not see a link that was sent, and a person is asked twice in 30 days', async () => {
    await refer(w, fr).expect(201);
    const s = await latest();
    const { body } = await w.recruiter.post(`/staff/submissions/${s.id}/consent-link`).expect(200);
    expect(body).toEqual({ sent: true, hours: 72 });
    await w.recruiter.post(`/staff/submissions/${s.id}/consent-link`).expect(409);
    expect(sent).toHaveLength(2);
  });

  test('30 consent messages a day for one partner', async () => {
    await db.smsMessage.createMany({ data: Array.from({ length: 30 }, (_, i) => ({ purpose: 'CONSENT_LINK', phoneKey: `90000000${10 + i}`, subject: `x${i}`, partnerId: fr.partner.id, createdAt: new Date() })) });
    await refer(w, fr).expect(201); // kept, but not sent
    expect(sent).toHaveLength(0);
    const s = await latest();
    await w.recruiter.post(`/staff/submissions/${s.id}/consent-link`).expect(409);
    expect(await db.consentRequest.count()).toBe(0); // the candidate's two requests are not used up
    await db.smsMessage.updateMany({ data: { createdAt: addDays(new Date(), -2) } });
    await w.recruiter.post(`/staff/submissions/${s.id}/consent-link`).expect(200);
    expect(sent).toHaveLength(1);
  });

  test('when the provider is down, staff get the link, and the code is still needed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    answer = 503;
    await refer(w, fr).expect(201);
    expect(await db.consentRequest.count()).toBe(0);
    const s = await latest();
    const { body } = await w.recruiter.post(`/staff/submissions/${s.id}/consent-link`).expect(200);
    expect(body.sent).toBe(false);
    await browser().post(`/public/consent/${body.url.split('/').pop()}`, { agree: true }).expect(400);
    error.mockRestore();
  });
});

describe('forgot password', () => {
  const forgot = (email, b = browser()) => b.post('/auth/partner/password/forgot', { email }).expect(200);
  const arrives = (count) => vi.waitFor(() => expect(sent).toHaveLength(count), 5000);
  const NEXT = 'a brand new 99';

  test('sets a new password with the code and signs out every device', async () => {
    expect((await forgot(fr.user.email.toUpperCase())).body).toEqual({ ok: true });
    await arrives(1);
    const code = lastCode();
    expect(sent[0].to).toBe(`91${fr.partner.phone}`);
    const reset = (extra) => browser().post('/auth/partner/password/reset', { email: fr.user.email, code, password: NEXT, ...extra });
    await reset({ code: other(code) }).expect(400);
    await reset({ password: 'short' }).expect(400);
    await reset().expect(200);
    await reset().expect(400); // once only
    await fr.get('/partner/home').expect(401);
    await browser().post('/auth/partner/login', { email: fr.user.email, password: PASSWORD }).expect(401);
    await browser().post('/auth/partner/login', { email: fr.user.email, password: NEXT }).expect(200);
  });

  test('does not show whether an email has an account, and never works for staff', async () => {
    const known = await forgot(fr.user.email);
    await arrives(1);
    const again = await forgot(fr.user.email); // over the limit, same answer
    const unknown = await forgot('nobody@mail.test');
    const staff = await forgot(w.admin.user.email);
    expect([again.body, unknown.body, staff.body]).toEqual([known.body, known.body, known.body]);
    const wrong = async (email) => (await browser().post('/auth/partner/password/reset', { email, code: '000000', password: NEXT }).expect(400)).body;
    if (lastCode() !== '000000') expect(await wrong(fr.user.email)).toEqual(await wrong('nobody@mail.test'));
    expect(await db.smsMessage.count()).toBe(1);
  });

  test('keeps two-step sign-in on', async () => {
    await db.user.update({ where: { id: fr.user.id }, data: { mfaEnabledAt: new Date(), mfaSecretEnc: 'v1.x', lockedUntil: new Date(Date.now() + 600_000) } });
    await forgot(fr.user.email);
    await arrives(1);
    await browser().post('/auth/partner/password/reset', { email: fr.user.email, code: lastCode(), password: NEXT }).expect(200);
    const u = await db.user.findUnique({ where: { id: fr.user.id } });
    expect(u.mfaEnabledAt).not.toBeNull();
    expect(u.lockedUntil).not.toBeNull();
  });
});

const bank = (account, extra = {}) => ({ holder: 'Partner', account, accountAgain: account, ifsc: 'HDFC0001234', password: PASSWORD, ...extra });
describe('bank account change (R-30)', () => {
  test('needs a code sent to the phone on record, for that exact account', async () => {
    const waiting = () => db.partnerBankAccount.count({ where: { partnerId: fr.partner.id, status: 'PENDING' } });
    expect((await fr.post('/partner/profile/bank', bank('50100011112222')).expect(202)).body.to).toBe(fr.partner.phone.slice(-4));
    expect(await waiting()).toBe(0);
    expect(sent[0].to).toBe(`91${fr.partner.phone}`);
    expect(sent[0].message).toContain('2222');
    const code = sent[0].message.slice(0, 6);
    await fr.post('/partner/profile/bank', bank('50100011113333', { code })).expect(400);
    await fr.post('/partner/profile/bank', bank('50100011112222', { code, ifsc: 'ICIC0001234' })).expect(400);
    await fr.post('/partner/profile/bank', bank('50100011112222', { code: other(code) })).expect(400);
    expect(await waiting()).toBe(0);
    await fr.post('/partner/profile/bank', bank('50100011112222', { code })).expect(201);
    expect(await waiting()).toBe(1);
    await fr.post('/partner/profile/bank', bank('50100011112222', { code })).expect(400);
  });

  test('a first account needs no code', async () => {
    const p = await partner('CR', { bank: null });
    await p.post('/partner/profile/bank', bank('50100044445555')).expect(201);
    expect(sent).toHaveLength(0);
  });
});
