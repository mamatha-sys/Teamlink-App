// Risk signals from section 10.2 that come from what partners send and which accounts belong together.
import zlib from 'node:zlib';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { config } from '../src/config.js';
import { likeness, resumeSketch, sketch } from '../src/lib/resume-text.js';
import { riskOf } from '../src/services/fraud.js';
import { browser, consentLink, db, job, latest, partner, PASSWORD, pdf, person, refer, uniquePhone, wipe, world } from './helpers.js';

let w;
beforeEach(async () => { w = await world(); config.voipPrefixes = []; });
afterAll(async () => { await wipe(); await db.$disconnect(); });

const rows = (partnerId) => db.fraudSignal.findMany({ where: { partnerId }, orderBy: { createdAt: 'asc' } });
const signals = async (p) => (await rows(p.partner.id)).map((s) => s.code);
const level = async (p) => (await riskOf(db, p.partner.id)).level;
const send = (p, file, who = person()) => p.post('/partner/referrals', { jobId: w.job.id, ...who }, file).expect(201);
const account = (number) => ({ holder: 'Test', account: number, accountAgain: number, ifsc: 'ICIC0000001', password: PASSWORD });
const signIn = (b, p) => b.post('/auth/partner/login', { email: p.user.email, password: PASSWORD }).expect(200);

const TEXT = 'Sales manager with eleven years in textile trading across Telangana and Andhra. Led a team of nine people, opened forty new dealers, handled collections and yearly targets. Before that worked as area officer for a paint company in Warangal, planning visits and training new staff. Good at Telugu Hindi and English, spreadsheets and customer care.';
const OTHER = 'Registered nurse from Vijayawada who worked six years in intensive care at two hospitals. Looked after patients on ventilators, prepared shift reports, trained junior nurses and kept infection records. Finished general nursing in Guntur and holds a current state council registration. Wants a day shift near home with a teaching hospital.';
const flate = (s) => { const z = zlib.deflateSync(s); return Buffer.concat([Buffer.from(`5 0 obj <</Length ${z.length}/Filter/FlateDecode>>\nstream\r\n`), z, Buffer.from('\nendstream endobj\n')]); };
// Every word split and spaced the way PDF writers do it.
const asPdf = (text) => Buffer.concat([Buffer.from('%PDF-1.4\n'), flate(`BT /F1 11 Tf 1 0 0 1 50 700 Tm ${text.split(' ').map((x) => `[(${x.slice(0, 2)}) -12 (${x.slice(2)}) -300] TJ`).join(' ')} ET`), Buffer.from('%%EOF')]);
// Google Docs and Chrome number the letters of a font themselves and add a table (ToUnicode).
function ownLetters(text) {
  const used = [...new Set(text)];
  const hex = (x) => x.toString(16).padStart(4, '0');
  const table = `${used.length} beginbfchar\n${used.map((ch, i) => `<${hex(i + 1)}> <${hex(ch.charCodeAt(0))}>`).join('\n')}\nendbfchar`;
  const body = flate(`BT /F4 11 Tf <${[...text].map((ch) => hex(used.indexOf(ch) + 1)).join('')}> Tj ET`);
  return Buffer.concat([Buffer.from('%PDF-1.4\n3 0 obj <</Font <</F4 4 0 R>>>> endobj\n4 0 obj <</Type /Font /ToUnicode 5 0 R>> endobj\n'), flate(table), Buffer.from(body.toString('latin1').replace('5 0 obj', '6 0 obj'), 'latin1')]);
}
function asDocx(text) {
  const parts = [['[Content_Types].xml', '<Types/>'], ['word/document.xml', `<w:document><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:document>`]];
  const files = []; const list = []; let at = 0;
  for (const [path, xml] of parts) {
    const name = Buffer.from(path);
    const data = zlib.deflateRawSync(xml);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(xml.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
    files.push(local, name, data); list.push(entry, name); at += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(parts.length, 10); end.writeUInt32LE(at, 16);
  return Buffer.concat([...files, ...list, end]);
}
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

describe('many referrals within minutes', () => {
  test('the sixth one adds a signal, once a day', async () => {
    const p = await partner('CR');
    const second = await job(w);
    for (let i = 0; i < 5; i += 1) await refer(w, p).expect(201);
    expect(await signals(p)).toEqual([]);
    for (let i = 0; i < 2; i += 1) await refer(w, p, person(), second.id).expect(201);
    expect(await rows(p.partner.id)).toMatchObject([{ code: 'BURST', points: 10 }]);
    expect(await level(p)).toBe('GREEN');
  });

  test('people who answer a referral link do not count', async () => {
    const p = await partner('CR');
    const second = await job(w);
    for (let i = 0; i < 7; i += 1) await browser().post(`/public/refer/${p.partner.referralCode}`, { jobId: i < 4 ? w.job.id : second.id, ...person(), consent: true }).expect(201);
    await refer(w, p, person(), second.id).expect(201);
    expect(await signals(p)).toEqual([]);
  });
});

describe('phone numbers', () => {
  test('two numbers in a row are left alone, a third adds a signal', async () => {
    const p = await partner('CR');
    for (const phone of ['9000012341', '9000012343']) await refer(w, p, person({ phone })).expect(201);
    expect(await signals(p)).toEqual([]);
    for (const phone of ['9000012342', '9000012344']) await refer(w, p, person({ phone })).expect(201);
    expect(await rows(p.partner.id)).toMatchObject([{ code: 'ODD_NUMBERS', points: 10 }]);
  });

  test('an internet number adds a signal only when its first digits are listed', async () => {
    const p = await partner('CR');
    await refer(w, p, person({ phone: '7100000001' })).expect(201);
    expect(await signals(p)).toEqual([]);
    config.voipPrefixes = ['7100'];
    await refer(w, p, person({ phone: '7100055555' })).expect(201);
    expect(await signals(p)).toEqual(['ODD_NUMBERS']);
  });
});

describe('resumes', () => {
  test('one file for two people adds a signal, also from another partner', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    await send(a, pdf);
    await send(b, pdf);
    expect(await signals(a)).toEqual([]);
    expect(await rows(b.partner.id)).toMatchObject([{ code: 'RESUME_REUSED', points: 10, submissionId: (await latest()).id }]);
  });

  test('the same person sent by two partners is fine', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    await send(a, asPdf(TEXT), who);
    await send(b, asPdf(TEXT), who);
    expect(await signals(b)).toEqual([]);
  });

  test('nearly the same text adds a signal, a different resume does not', async () => {
    const p = await partner('CR');
    await send(p, asPdf(`Anil Kumar 9876500001 ${TEXT}`));
    await send(p, asPdf(OTHER));
    expect(await signals(p)).toEqual([]);
    await send(p, asDocx(`Ravi Teja 9123400002 ${TEXT}`));
    const [s] = await rows(p.partner.id);
    expect(s.code).toBe('RESUME_REUSED');
    expect(s.evidence).toMatch(/text is about \d+% the same as REF-00001/);
  });

  test('words are read from PDF and Word files, and a damaged file is only skipped', async () => {
    const plain = sketch(TEXT);
    expect(plain.length).toBeGreaterThan(30);
    expect(likeness(await resumeSketch(asPdf(TEXT), 'application/pdf'), plain)).toBe(1);
    expect(likeness(await resumeSketch(asDocx(TEXT), DOCX), plain)).toBe(1);
    expect(likeness(await resumeSketch(ownLetters(TEXT), 'application/pdf'), plain)).toBe(1);
    expect(likeness(sketch(OTHER), plain)).toBeLessThan(0.1);
    expect(await resumeSketch(Buffer.from('PK\x03\x04 word/ broken'), DOCX)).toEqual([]);
    expect(await resumeSketch(asPdf(TEXT).subarray(0, 120), 'application/pdf')).toEqual([]);
    expect(await resumeSketch(Buffer.concat([Buffer.from('%PDF-1.4\n'), flate('BT '.repeat(10_000_000))]), 'application/pdf')).toEqual([]); // unpacks to far too much
  });
});

describe('consent', () => {
  const answer = async (p, from) => {
    await refer(w, p).expect(201);
    await from.post(await consentLink(w, (await latest()).id), { agree: true }).expect(200);
  };

  test("the partner's own device adds 35 points every time, and two open a case but ban nobody", async () => {
    const p = await partner('CR');
    await answer(p, p);
    expect(await rows(p.partner.id)).toMatchObject([{ code: 'SAME_DEVICE_CONSENT', points: 35 }]);
    expect(await level(p)).toBe('AMBER');
    await answer(p, p);
    expect(await level(p)).toBe('RED');
    expect(await db.fraudCase.count({ where: { partnerId: p.partner.id, status: 'OPEN' } })).toBe(1);
    expect((await db.partner.findUnique({ where: { id: p.partner.id } })).status).toBe('ACTIVE');
  });

  test('the same home or office network counts only together with something else', async () => {
    const p = await partner('CR');
    for (let i = 0; i < 3; i += 1) await answer(p, browser(p.ip));
    expect(await rows(p.partner.id)).toMatchObject([{ code: 'SAME_NETWORK_CONSENT', points: 35 }]);
    expect(await riskOf(db, p.partner.id)).toEqual({ score: 0, level: 'GREEN' });
    await send(p, pdf);
    await send(p, pdf);
    expect(await riskOf(db, p.partner.id)).toEqual({ score: 45, level: 'AMBER' });
  });
});

describe('links to a suspended or flagged partner', () => {
  const ban = (p) => db.partner.update({ where: { id: p.partner.id }, data: { status: 'SUSPENDED' } });
  const register = (extra) => ({ role: 'CR', name: 'Ravi Teja', dob: '1992-02-02', phone: uniquePhone(), email: `ravi${uniquePhone()}@mail.test`, password: 'long enough 1', terms: true, notRelated: true, ...extra });

  test('one device is one signal, for the new partner only', async () => {
    const [bad, p] = [await partner('CR'), await partner('CR')];
    await ban(bad);
    const shared = browser();
    await signIn(shared, bad);
    for (let i = 0; i < 2; i += 1) await signIn(shared, p);
    await signIn(shared, bad);
    expect(await rows(p.partner.id)).toMatchObject([{ code: 'FLAGGED_LINK', points: 35 }]);
    expect(await signals(bad)).toEqual([]);
    expect(await level(p)).toBe('AMBER');
  });

  test('registering on the device is caught, also after a case was confirmed and the partner let back', async () => {
    const bad = await partner('CR');
    await db.fraudCase.create({ data: { code: 'FC-T', partnerId: bad.partner.id, status: 'CONFIRMED' } });
    await bad.post('/auth/partner/register', register()).expect(201);
    const fresh = await db.partner.findFirst({ where: { name: 'Ravi Teja' } });
    expect(await rows(fresh.id)).toMatchObject([{ code: 'FLAGGED_LINK' }]);
  });

  test('a device already counted between two partners is not counted again after one is suspended', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const shared = browser();
    for (const p of [a, b]) await signIn(shared, p);
    await ban(a);
    await signIn(shared, b);
    expect(await signals(b)).toEqual(['SHARED_DEVICE']);
  });

  test('the bank account and the PAN are refused, with one signal each', async () => {
    const [bad, p] = [await partner('CR', { bank: '50100011112222' }), await partner('CR', { bank: null, status: 'PENDING' })];
    await db.partner.update({ where: { id: bad.partner.id }, data: { status: 'PENDING' } });
    await bad.put('/partner/profile/tax', { pan: 'ABCPK1234L' }).expect(200);
    await ban(bad);
    for (let i = 0; i < 2; i += 1) await p.post('/partner/profile/bank', account('50100011112222')).expect(409);
    expect(await signals(p)).toEqual(['FLAGGED_LINK']);
    expect(await db.partnerBankAccount.count({ where: { partnerId: p.partner.id } })).toBe(0);
    await p.put('/partner/profile/tax', { pan: 'ABCPK1234L' }).expect(409);
    expect(await signals(p)).toEqual(['FLAGGED_LINK', 'FLAGGED_LINK']);
    expect(await level(p)).toBe('RED');
  });

  test('registering again with the same phone is refused like any other, and staff see an alert', async () => {
    const [bad, fine] = [await partner('CR'), await partner('CR')];
    await ban(bad);
    const answers = [];
    for (const p of [bad, fine]) answers.push((await browser().post('/auth/partner/register', register({ phone: p.partner.phone })).expect(403)).body);
    expect(answers[0]).toEqual(answers[1]);
    expect(await rows(null)).toMatchObject([{ code: 'FLAGGED_LINK' }]);
    expect((await w.admin.get('/staff/fraud').expect(200)).body.signals).toMatchObject([{ title: 'Linked to a suspended or flagged partner' }]);
  });
});
