import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { verifyChain } from '../src/lib/audit.js';
import { identify } from '../src/lib/filecheck.js';
import { app, db, forge, joined, latest, partner, pdf, person, refer, share, world } from './helpers.js';

config.storageDir = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'uploads-test-')), 'files'); // its own, so files can be counted
const real = { ...config.clamd };
let w; let fr; let closers = [];
beforeEach(async () => { w = await world(); fr = await partner('FR'); await share(w, fr); });
afterEach(async () => {
  Object.assign(config.clamd, real);
  vi.restoreAllMocks();
  for (const close of closers) await close();
  closers = [];
});
afterAll(async () => { await fs.rm(path.dirname(config.storageDir), { recursive: true }); await db.$disconnect(); });

const stored = async () => (await fs.readdir(config.storageDir).catch(() => [])).length;

// Reads the INSTREAM command the way clamd does. answer(bytes) gives the reply, or null to say nothing.
async function fakeClamd(answer, then) {
  const seen = [];
  const sockets = new Set();
  const server = net.createServer((s) => {
    sockets.add(s);
    s.on('error', () => {});
    let buf = Buffer.alloc(0);
    let done = false;
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const command = 'zINSTREAM\0';
      if (done || buf.length < command.length) return;
      expect(buf.toString('latin1', 0, command.length)).toBe(command);
      const parts = [];
      for (let at = command.length; at + 4 <= buf.length;) {
        const size = buf.readUInt32BE(at);
        if (!size) {
          done = true;
          const file = Buffer.concat(parts);
          seen.push(file);
          const reply = answer(file);
          if (reply !== null) s.end(reply);
          then?.(s);
          return;
        }
        parts.push(buf.subarray(at + 4, at + 4 + size));
        at += 4 + size;
      }
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  Object.assign(config.clamd, { host: '127.0.0.1', port: server.address().port, timeoutMs: 3000 });
  closers.push(() => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(r); }));
  return seen;
}
const looksForVirus = (file) => (file.includes('PRETEND-VIRUS') ? 'stream: Test.Virus-1 FOUND\0' : 'stream: OK\0');
const infected = Buffer.from('%PDF-1.4 PRETEND-VIRUS\n%%EOF');

describe('virus scanner', () => {
  test('a clean file is scanned byte for byte and saved', async () => {
    const seen = await fakeClamd(looksForVirus);
    const big = Buffer.concat([pdf, Buffer.alloc(300_000, 'a')]);
    await fr.post('/partner/referrals', { jobId: w.job.id, ...person() }, big).expect(201);
    expect(seen).toHaveLength(1);
    expect(seen[0].equals(big)).toBe(true);
    expect(await db.storedFile.count()).toBe(1);
  });

  test('an infected file is refused, not saved, and recorded with who sent it', async () => {
    await fakeClamd(looksForVirus);
    const before = await stored();
    const { body } = await fr.post('/partner/referrals', { jobId: w.job.id, ...person() }, infected).expect(400);
    expect(body).toMatchObject({ field: 'file', error: expect.stringContaining('has a virus') });
    expect(await stored()).toBe(before);
    expect(await db.submission.count()).toBe(0);
    const row = await db.auditLog.findFirst({ where: { action: 'Upload refused: virus found' } });
    expect(row).toMatchObject({ actorId: fr.user.id, ip: fr.ip });
    expect(row.detail).toMatch(/^Test\.Virus-1 in file\.pdf, SHA-256 [0-9a-f]{64}$/);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  test('every other upload is scanned too', async () => {
    await fakeClamd(looksForVirus);
    const cr = await partner('CR');
    const waiting = await partner('FR', { status: 'PENDING' });
    const { accept, spoken, ...who } = person();
    const { referralCode } = cr.partner;
    const sent = request(app).post(`/api/public/refer/${referralCode}`).set('x-teamlink', '1');
    for (const [k, v] of Object.entries({ jobId: w.job.id, ...who, consent: true })) sent.field(k, String(v));
    await sent.attach('file', infected, 'cv.pdf').expect(400);
    await waiting.post('/partner/profile/photo', {}, infected).expect(400);
    await w.fin1.post(`/staff/clients/${w.client.id}/agreements`, { signedOn: '2026-01-01', feePercent: 8.33, replacementDays: 60, paymentDays: 30, referralSharePercent: 20, capPlan: 'NONE' }, infected).expect(400);
    await w.recruiter.post('/staff/applications/x/join', { joiningDate: '2026-01-01', offeredCtc: 1_200_000 }, infected).expect(400);
    const rows = await db.auditLog.findMany({ where: { action: 'Upload refused: virus found' }, orderBy: { seq: 'asc' } });
    expect(rows.map((r) => r.actorName)).toEqual(['Referral page', waiting.partner.code, w.fin1.user.name, w.recruiter.user.name]);
  });

  test('no answer, a broken answer or an error means "try again", and nothing is saved', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = await stored();
    const refused = async () => {
      const { body } = await refer(w, fr).expect(503);
      expect(body).toMatchObject({ field: 'file', error: expect.stringContaining('try again') });
    };
    for (const answer of [() => 'INSTREAM size limit exceeded. ERROR\0', () => 'stream: O', () => '', () => null]) {
      await fakeClamd(answer);
      config.clamd.timeoutMs = 300;
      await refused();
    }
    await closers.pop()(); // switched off
    await refused();
    expect(await stored()).toBe(before);
    expect(await db.submission.count()).toBe(0);
  });

  test('without a scanner uploads work, and only the Super Admin is told', async () => {
    await refer(w, fr).expect(201);
    expect((await w.admin.get('/staff/dashboard').expect(200)).body.virusScanOff).toBe(true);
    expect((await w.fin1.get('/staff/dashboard').expect(200)).body).not.toHaveProperty('virusScanOff');
    await fakeClamd(looksForVirus);
    expect((await w.admin.get('/staff/dashboard').expect(200)).body.virusScanOff).toBe(false);
  });
});

// ---- what is inside the file ---------------------------------------------------------------
const pdfOf = (body) => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(body, 'latin1'), Buffer.from('\n%%EOF\n')]);
const packed = (text) => pdfOf(`4 0 obj << /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode >>\nstream\n${zlib.deflateSync(text).toString('latin1')}\nendstream endobj`);

function docx(files = {}) {
  const all = { '[Content_Types].xml': '<Types/>', 'word/document.xml': '<w:document/>', ...files };
  const parts = []; const dir = [];
  let at = 0;
  for (const [name, text] of Object.entries(all)) {
    const data = zlib.deflateRawSync(text);
    const head = Buffer.alloc(30); head.write('PK\x03\x04', 'latin1'); head.writeUInt16LE(8, 8); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(text.length, 22); head.writeUInt16LE(name.length, 26);
    const row = Buffer.alloc(46); row.write('PK\x01\x02', 'latin1'); row.writeUInt16LE(8, 10); row.writeUInt32LE(data.length, 20); row.writeUInt32LE(text.length, 24); row.writeUInt16LE(name.length, 28); row.writeUInt32LE(at, 42);
    parts.push(head, Buffer.from(name), data);
    dir.push(row, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22); end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(Object.keys(all).length, 10); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...dir, end]);
}
const link = (type, target) => docx({ 'word/_rels/settings.xml.rels': `<Relationships><Relationship Id="r1" Type="http://x/relationships/${type}" Target="${target}" TargetMode="External"/></Relationships>` });

describe('file contents', () => {
  test('ordinary files pass', () => {
    expect(identify(pdfOf('1 0 obj << /Title (Java/JavaScript \\(Launch\\) developer) /URI (https://x.test/JavaScript) /OpenAction [3 0 R /Fit] >> endobj'))).toBe('application/pdf');
    expect(identify(packed('1 0 << /T (/JavaScript) >>'))).toBe('application/pdf');
    expect(identify(docx())).toMatch(/wordprocessingml/);
    expect(identify(link('hyperlink', 'https://x.test'))).toMatch(/wordprocessingml/);
    expect(identify(link('attachedTemplate', 'file:///C:\\Users\\R&amp;D\\cv.dotx'))).toMatch(/wordprocessingml/);
  });

  test.each([
    ['a script', pdfOf('1 0 obj << /OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >> >> endobj')],
    ['a script with a disguised name', pdfOf('1 0 obj << /S /Java#53cript >> endobj')],
    ['a script in compressed objects', packed('1 0 << /S /JavaScript >>')],
    ['a script between brackets that never close', pdfOf('(\n1 0 obj << /S /JavaScript >> endobj\n)')],
    ['a script inside a pretend stream', pdfOf('<< >> stream\n1 0 obj << /S /JavaScript >> endobj\nendstream')],
    ['a program to start', pdfOf('1 0 obj << /S /Launch /F (cmd.exe) >> endobj')],
    ['another file inside', pdfOf('1 0 obj << /Type /EmbeddedFile >> endobj')],
  ])('a PDF with %s is refused', (_, file) => expect(() => identify(file)).toThrow('has scripts'));

  test('locked and unreadable PDFs are refused', () => {
    expect(() => identify(pdfOf('trailer << /Encrypt 5 0 R >>'))).toThrow('locked');
    expect(() => identify(pdfOf('1 0 obj << /Type /ObjStm /Filter /FlateDecode >>\nstream\nnot zlib\nendstream endobj'))).toThrow('could not be checked');
    expect(() => identify(packed(Buffer.alloc(40_000_000, ' ')))).toThrow('could not be checked');
  });

  test('a hostile PDF does not keep the server busy', () => {
    const started = Date.now();
    for (const bit of ['(', 'stream ', 'stream 1 0 obj ', '/ObjStm/Filter/FlateDecode stream ']) {
      try { identify(pdfOf(bit.repeat(4_000_000 / bit.length))); } catch { /* refused is fine */ }
    }
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  test.each([
    ['macros', docx({ 'word/vbaProject.bin': 'x' })],
    ['a renamed macro part', docx({ '[Content_Types].xml': '<Override PartName="/word/a.bin" ContentType="application/vnd.ms-office.vbaProject"/>' })],
    ['a packed program', docx({ 'word/embeddings/oleObject1.bin': 'x' })],
    ['a template from the web', link('attachedTemplate', 'https://bad.test/x.dotm')],
    ['a disguised web template', link('attachedTemplate', '&#104;ttps://bad.test/x.dotm')],
    ['a template from another computer', link('attachedTemplate', 'file:///\\\\bad.test\\x.dotm')],
    ['an object from the web', link('oleObject', 'mhtml:http://bad.test/x.html!x')],
  ])('a Word file with %s is refused', (_, file) => expect(() => identify(file)).toThrow('has macros'));

  test('damaged, renamed and pretend files are not recognised', () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex');
    expect(identify(png)).toBe('image/png');
    const huge = Buffer.from(png); huge.writeUInt32BE(900_000, 16);
    const jpg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0000b080010001001011100', 'hex');
    expect(identify(jpg)).toBe('image/jpeg');
    const badEnd = docx(); badEnd.writeUInt32LE(0xffffff, badEnd.length - 6);
    for (const file of [huge, png.subarray(0, 9), jpg.subarray(0, 12), Buffer.alloc(0), Buffer.from('<html>'), Buffer.from('%PDF-1.4 cut'), docx().subarray(0, 90), Buffer.from('PK\x03\x04 word/ just text'), badEnd]) expect(identify(file)).toBeNull();
  });
});

describe('storage and downloads', () => {
  test('each role opens only its own kinds of file, and partners none', async () => {
    const a = await joined(w, fr);
    for (const [id, refused] of [[a.resumeId, 'fin1'], [a.joiningProofId, null]]) {
      for (const who of ['admin', 'recruiter', 'fraud', 'fin1']) await w[who].get(`/staff/files/${id}`).expect(who === refused ? 403 : 200);
      await fr.get(`/staff/files/${id}`).expect(401);
      await request(app).get(`/api/staff/files/${id}`).expect(401);
    }
    const loose = await db.storedFile.create({ data: { storedName: 'loose', originalName: 'x', mime: 'application/pdf', size: 1, sha256: 'x' } });
    await w.admin.get(`/staff/files/${loose.id}`).expect(404);
    await w.admin.get('/staff/files/..%2F..%2Fpackage.json').expect(404);
  });

  test('a file is a private download, named by its real type, and cannot lead outside storage', async () => {
    await refer(w, fr).expect(201);
    const { resumeId } = await latest();
    const row = await db.storedFile.update({ where: { id: resumeId }, data: { originalName: 'resume.exe' } });
    const onDisk = await fs.stat(path.join(config.storageDir, row.storedName));
    expect(onDisk.mode & 0o077).toBe(0);
    const res = await w.recruiter.get(`/staff/files/${resumeId}`).expect(200);
    expect(res.body.subarray(0, pdf.length).equals(pdf)).toBe(true);
    expect(res.headers).toMatchObject({
      'content-type': 'application/pdf', 'content-disposition': 'attachment; filename=resume.exe.pdf', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
    });
    await fs.writeFile(path.join(config.storageDir, '../outside-uploads-test'), 'secret');
    await forge('StoredFile', () => db.storedFile.update({ where: { id: resumeId }, data: { storedName: '../outside-uploads-test' } }));
    const out = await w.recruiter.get(`/staff/files/${resumeId}`);
    await fs.rm(path.join(config.storageDir, '../outside-uploads-test'));
    expect(out.status).toBeGreaterThanOrEqual(400);
    expect(String(out.body)).not.toContain('secret');
    await forge('StoredFile', () => db.storedFile.update({ where: { id: resumeId }, data: { storedName: 'gone' } }));
    expect((await w.recruiter.get(`/staff/files/${resumeId}`).expect(404)).body.error).toContain('missing from storage');
  });

  test('a file over 5 MB is refused, and storage inside the public folder stops the start', async () => {
    const { body } = await fr.post('/partner/referrals', { jobId: w.job.id, ...person() }, Buffer.concat([pdf, Buffer.alloc(5 * 1024 * 1024)])).expect(400);
    expect(body.error).toContain('5 MB');
    const was = config.storageDir;
    config.storageDir = path.resolve(import.meta.dirname, '../../web/dist/files');
    try { expect(() => createApp()).toThrow('STORAGE_DIR'); } finally { config.storageDir = was; }
  });

  test('a photo cannot be swapped once staff have verified the partner', async () => {
    const p = await partner('FR', { status: 'PENDING' });
    const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001', 'hex');
    await p.post('/partner/profile/photo', {}, png).expect(201);
    const { photoId } = await db.partner.findUnique({ where: { id: p.partner.id } });
    // Verified while the scanner is still busy with the second photo.
    await fakeClamd(() => null, async (s) => {
      await db.partner.update({ where: { id: p.partner.id }, data: { status: 'ACTIVE' } });
      s.end('stream: OK\0');
    });
    const before = await stored();
    await p.post('/partner/profile/photo', {}, png).expect(409);
    expect(await stored()).toBe(before);
    expect((await db.partner.findUnique({ where: { id: p.partner.id } })).photoId).toBe(photoId);
  });
});
