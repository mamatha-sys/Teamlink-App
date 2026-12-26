// PAN and bank name lookup (R-02, R-29, R-30) against a fake provider on this machine.
import http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { config } from '../src/config.js';
import { compareNames } from '../src/lib/names.js';
import { db, partner, PASSWORD, world } from './helpers.js';

const PAN = 'ABCPK1234L';
const ACCOUNT = '50100011112222';
const panOk = (name, extra) => ({ pan: PAN, reference_id: 161, valid: true, pan_status: 'VALID', registered_name: name, message: 'PAN verified successfully', ...extra });
const bankOk = (name, extra) => ({ reference_id: 34, name_at_bank: name, account_status: 'VALID', account_status_code: 'ACCOUNT_IS_VALID', ...extra });

let server;
let reply; // (path, body, res) => object to send, or undefined when it answered itself
let asked;
let printed;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const body = JSON.parse(raw);
      asked.push({ path: req.url, body, id: req.headers['x-client-id'], secret: req.headers['x-client-secret'] });
      const out = await reply(req.url, body, res);
      if (out) res.setHeader('Content-Type', 'application/json').end(JSON.stringify(out));
    });
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
});
afterAll(() => { server.closeAllConnections(); server.close(); });

let w;
let p;
beforeEach(async () => {
  asked = [];
  printed = ['log', 'warn', 'error'].map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
  config.nameLookup = { url: `http://127.0.0.1:${server.address().port}`, clientId: 'id-1', clientSecret: 'secret-1', timeoutMs: 300 };
  w = await world();
  p = await partner('FR', { status: 'PENDING', bank: null, name: 'Ravi Teja Kumar', photoId: 'photo', verifiedAt: null });
  await p.put('/partner/profile/tax', { pan: PAN }).expect(200);
  await addBank();
});
// Whatever happened in the test, no full number and no secret reached the log or the records.
afterEach(async () => {
  const written = JSON.stringify([await db.auditLog.findMany(), await db.nameCheck.findMany(), await db.partnerNotice.findMany(), printed.map((s) => s.mock.calls)]);
  for (const secret of [PAN, ACCOUNT, 'secret-1']) expect(written).not.toContain(secret);
  vi.restoreAllMocks();
  config.nameLookup = null;
});

const addBank = (account = ACCOUNT) => p.post('/partner/profile/bank', { holder: 'Ravi', account, accountAgain: account, ifsc: 'HDFC0001234', password: PASSWORD }).expect(201);
const bank = () => db.partnerBankAccount.findFirst({ orderBy: { createdAt: 'desc' } });
const panLookup = () => w.fin1.post(`/staff/name-checks/pan/${p.partner.id}`);
const bankLookup = async () => w.fin1.post(`/staff/name-checks/bank/${(await bank()).id}`);
const now = () => db.partner.findUnique({ where: { id: p.partner.id } });

describe('comparing names', () => {
  test.each([
    ['Ravi Teja', 'TEJA  RAVI', 'SAME'], ['Ravi Teja', 'MR. RAVITEJA', 'SAME'], ['Reddy Sai Krishna', 'Saikrishna Reddy', 'SAME'], ["D'Souza José", 'JOSE DSOUZA', 'SAME'], ['A.B. Rao', 'RAO A B', 'SAME'], ['రవి తేజ', 'తేజ రవి', 'SAME'], ['Bright Hires Pvt Ltd', 'BRIGHT HIRES PRIVATE LIMITED', 'SAME'],
    ['Kumar Ravi Teja', 'K RAVI TEJA', 'CLOSE'], ['R Teja', 'Ravi Teja', 'CLOSE'], ['Kumar Ravi Teja', 'RAVITEJA K', 'CLOSE'], ['Ravi Teja', 'RAVITEJA K', 'CLOSE'], ['Ravi Teja', 'RAVI TEJA K', 'CLOSE'],
    ['Ravi Teja', 'Ramesh Teja', 'DIFFERENT'], ['Ravi Teja', 'Ravi', 'DIFFERENT'], ['Ravi T', 'R Teja', 'DIFFERENT'], ['Ravi Teja', 'R T', 'DIFFERENT'], ['Ravi Teja', 'Suresh Ravi Teja', 'DIFFERENT'], ['S Reddy', 'M Reddy', 'DIFFERENT'], ['Ravi', 'Ravi K', 'DIFFERENT'], ['Partner 5', 'Partner 57', 'DIFFERENT'], ['', '', 'DIFFERENT'], ['--', 'Ravi', 'DIFFERENT'], ['Ravi Teja Kumar', 'RAVITEJA S', 'DIFFERENT'], ['Raviteja', 'Ravi', 'DIFFERENT'],
  ])('%s and %s: %s', (a, b, result) => {
    expect(compareNames(a, b)).toBe(result);
    expect(compareNames(b, a)).toBe(result);
  });
});

describe('lookup service', () => {
  test('matching names are saved, and people still approve the account and the partner', async () => {
    reply = (path) => (path === '/pan' ? panOk('KUMAR RAVI TEJA') : bankOk('MR RAVITEJA'));
    expect((await panLookup().expect(200)).body).toEqual({ result: 'SAME', name: 'KUMAR RAVI TEJA' });
    expect((await bankLookup()).body.result).toBe('DIFFERENT');
    await addBank();
    reply = () => bankOk('RAVITEJA K');
    expect((await bankLookup()).body).toEqual({ result: 'CLOSE', name: 'RAVITEJA K' });

    expect(asked[0]).toEqual({ path: '/pan', body: { pan: PAN, name: 'Ravi Teja Kumar' }, id: 'id-1', secret: 'secret-1' });
    expect(asked[1]).toMatchObject({ path: '/bank-account/sync', body: { bank_account: ACCOUNT, ifsc: 'HDFC0001234' } });
    const b = await bank();
    expect(b).toMatchObject({ status: 'CHECKED', nameAtBank: 'RAVITEJA K', usableFrom: null, verifiedById: null });
    expect((await now()).status).toBe('PENDING');
    await w.admin.post(`/staff/partners/${p.partner.id}/status`, { status: 'ACTIVE' }).expect(409);
    await w.fin1.post(`/staff/bank-accounts/${b.id}/decide`, { approve: true, note: 'Called them' }).expect(403);
    await w.admin.post(`/staff/bank-accounts/${b.id}/decide`, { approve: true, note: 'Called them' }).expect(200);
    expect((await now()).status).toBe('PENDING');
    await w.admin.post(`/staff/partners/${p.partner.id}/status`, { status: 'ACTIVE' }).expect(200);

    const { body } = await w.admin.get(`/staff/name-checks/${p.partner.id}`).expect(200);
    expect(body.lookup).toBe(true);
    expect(body.checks.map((c) => [c.of, c.result, c.reference, c.typed, c.by])).toEqual([
      ['Bank account ending 2222', 'CLOSE', '34', false, w.fin1.user.name], ['Bank account ending 2222', 'DIFFERENT', '34', false, w.fin1.user.name], ['PAN', 'SAME', '161', false, w.fin1.user.name],
    ]);
    await panLookup().expect(409); // already checked, so nothing more is asked
    expect(asked).toHaveLength(3);
  });

  test('a Super Admin who looked up the account cannot also approve it', async () => {
    reply = () => bankOk('RAVI TEJA KUMAR');
    const b = await bank();
    await w.admin.post(`/staff/name-checks/bank/${b.id}`).expect(200);
    await w.admin.post(`/staff/bank-accounts/${b.id}/decide`, { approve: true, note: 'Called them' }).expect(409);
  });

  test('a different name fails, and cannot be typed over, even after entering the same PAN again', async () => {
    reply = (path) => (path === '/pan' ? panOk('SOMEONE ELSE') : bankOk('SOMEONE ELSE'));
    expect((await panLookup().expect(200)).body.result).toBe('DIFFERENT');
    await w.fin1.post(`/staff/partners/${p.partner.id}/pan-check`, { nameOnPan: 'Ravi Teja Kumar' }).expect(409);
    await p.put('/partner/profile/tax', { pan: PAN }).expect(200);
    await w.fin1.post(`/staff/partners/${p.partner.id}/pan-check`, { nameOnPan: 'Ravi Teja Kumar' }).expect(409);
    expect((await now()).panCheckedAt).toBeNull();

    expect((await bankLookup()).body.result).toBe('DIFFERENT');
    expect(await bank()).toMatchObject({ status: 'REJECTED', nameAtBank: 'SOMEONE ELSE' });
    expect((await db.partnerNotice.findFirst()).text).toMatch(/not your own/);
  });

  test('two names that each fit the partner but not each other fail', async () => {
    await db.partner.update({ where: { id: p.partner.id }, data: { name: 'R Teja' } });
    reply = (path) => (path === '/pan' ? panOk('RAVI TEJA') : bankOk('RAMESH TEJA'));
    expect((await panLookup()).body.result).toBe('CLOSE');
    expect((await bankLookup()).body.result).toBe('DIFFERENT');
  });
  test('the same is caught when the bank is checked before the PAN', async () => {
    await db.partner.update({ where: { id: p.partner.id }, data: { name: 'R Teja' } });
    reply = (path) => (path === '/pan' ? panOk('RAVI TEJA') : bankOk('RAMESH TEJA'));
    expect((await bankLookup()).body.result).toBe('CLOSE');
    expect((await panLookup()).body.result).toBe('DIFFERENT');
    expect((await now()).panCheckedAt).toBeNull();
  });

  test('a PAN that is not active and an account that does not exist fail', async () => {
    reply = (path) => (path === '/pan' ? panOk('RAVI TEJA KUMAR', { pan_status: 'DEACTIVATED' }) : { reference_id: 35, name_at_bank: null, account_status: 'INVALID', account_status_code: 'INVALID_ACCOUNT_FAIL' });
    expect((await panLookup()).body).toEqual({ result: 'INVALID', name: null });
    expect((await now()).panCheckedAt).toBeNull();
    expect((await bankLookup()).body.result).toBe('INVALID');
    expect((await bank()).status).toBe('REJECTED');
  });

  test.each([
    ['no answer in time', () => undefined],
    ['error 500', (path, body, res) => { res.statusCode = 500; return { message: `Failed for ${JSON.stringify(body)}` }; }],
    ['error 422', (path, body, res) => { res.statusCode = 422; return { code: 'npci_unavailable', message: `Failed for ${JSON.stringify(body)}` }; }],
    ['unreadable answer', (path, body, res) => { res.end(`<p>${JSON.stringify(body)}</p>`); }],
    ['could not connect', (path, body, res) => { res.destroy(); }],
    ['unclear answer', () => ({ account_status: 'INVALID', account_status_code: 'SOMETHING_NEW' })],
    ['no name in the answer', (path) => (path === '/pan' ? panOk('') : bankOk(null))],
    ['the name was partly hidden', (path) => (path === '/pan' ? panOk('RAVI T*** K***') : bankOk('RAVI T*** K***'))],
  ])('service trouble (%s) decides nothing, and Finance can type the names', async (reason, how) => {
    const typePan = () => w.fin1.post(`/staff/partners/${p.partner.id}/pan-check`, { nameOnPan: 'RAVI TEJA KUMAR' });
    const b = await bank();
    const typeBank = () => w.fin1.post(`/staff/bank-accounts/${b.id}/check`, { nameAtBank: 'RAVI TEJA KUMAR' });
    await typePan().expect(409); // the service comes first
    await typeBank().expect(409);

    reply = how;
    expect((await panLookup().expect(200)).body).toEqual({ result: 'FAILED', name: null });
    expect((await bankLookup()).body.result).toBe('FAILED');
    expect((await now()).panCheckedAt).toBeNull();
    expect((await bank()).status).toBe('PENDING');
    expect((await db.auditLog.findMany({ where: { detail: { contains: `lookup failed, ${reason}` } } }))).toHaveLength(2);

    await typePan().expect(200);
    expect((await typeBank().expect(200)).body.matched).toBe(true);
    expect((await bank()).status).toBe('CHECKED');
    expect((await db.nameCheck.findMany({ orderBy: { createdAt: 'desc' }, take: 2 })).map((c) => [c.result, c.typed])).toEqual([['SAME', true], ['SAME', true]]);
  });

  test('a PAN or account changed during the lookup is not marked as checked', async () => {
    reply = async (path) => {
      if (path === '/pan') { await p.put('/partner/profile/tax', { pan: 'ABCPK9999L' }); return panOk('RAVI TEJA KUMAR'); }
      await addBank('50100077776666');
      return bankOk('RAVI TEJA KUMAR');
    };
    config.nameLookup.timeoutMs = 5000;
    await panLookup().expect(409);
    expect((await now()).panCheckedAt).toBeNull();
    expect((await bankLookup()).status).toBe(409);
    expect((await bank()).status).toBe('PENDING');
  });

  test('a changed account is looked up again and still waits 15 days', async () => {
    reply = () => bankOk('RAVI TEJA KUMAR');
    const approve = async () => { await bankLookup(); await w.admin.post(`/staff/bank-accounts/${(await bank()).id}/decide`, { approve: true, note: 'Called them' }).expect(200); };
    await approve();
    await addBank('50100077776666');
    await approve();
    expect(asked).toHaveLength(2);
    expect((await bank()).usableFrom.getTime()).toBeGreaterThan(Date.now() + 14 * 86_400_000);
  });

  test('only Finance and the Super Admin may look up; partners see nothing', async () => {
    await w.recruiter.post(`/staff/name-checks/pan/${p.partner.id}`).expect(403);
    await w.fraud.post(`/staff/name-checks/bank/${(await bank()).id}`).expect(403);
    await p.get(`/staff/name-checks/${p.partner.id}`).expect(401);
    expect(asked).toHaveLength(0);
  });

  test('without a service, Finance types the names as before', async () => {
    config.nameLookup = null;
    await panLookup().expect(409);
    expect((await w.fin1.get(`/staff/name-checks/${p.partner.id}`).expect(200)).body).toEqual({ lookup: false, checks: [] });
    await w.fin1.post(`/staff/partners/${p.partner.id}/pan-check`, { nameOnPan: 'Someone Else' }).expect(409);
    await w.fin1.post(`/staff/partners/${p.partner.id}/pan-check`, { nameOnPan: 'K Ravi Teja' }).expect(200);
    await w.fin1.post(`/staff/bank-accounts/${(await bank()).id}/check`, { nameAtBank: 'Kumar Raviteja' }).expect(200);
    expect((await bank()).status).toBe('CHECKED');
    expect(asked).toHaveLength(0);
  });
});
