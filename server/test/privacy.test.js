import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { config, policy } from '../src/config.js';
import { accepted } from '../src/legal.js';
import { addDays, today, ymd } from '../src/lib/dates.js';
import { sha256 } from '../src/lib/crypto.js';
import { hideNames, verifyChain } from '../src/lib/audit.js';
import { runRetention } from '../src/services/retention.js';
import { requestsDue } from '../src/services/privacy.js';
import { taxKeepUntil } from '../src/services/erasure.js';
import { agreed, browser, claimOf, consent, consentLink, db, joined, invoice, latest, partner, payRun, person, readyInJune, refer, screeningForm, share, selected, staff, travel, trusted, uniquePhone, wipe, world } from './helpers.js';

let w;
beforeEach(async () => { w = await world(); });
afterAll(async () => { await wipe(); await db.$disconnect(); });

// Every row of every table that contains the text, so a forgotten column cannot hide.
async function whereIs(...needles) {
  const tables = await db.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
  const found = [];
  for (const { tablename } of tables) {
    const rows = await db.$queryRawUnsafe(`SELECT to_jsonb(t)::text AS row FROM "${tablename}" t`);
    for (const n of needles) if (rows.some((r) => r.row.toLowerCase().includes(String(n).toLowerCase()))) found.push(`${tablename}: ${n}`);
  }
  return found;
}
const ask = async (kind, who, extra = {}) => {
  const { body } = await browser().post('/your-data', { kind, name: who.name, phone: who.phone, email: who.email, ...extra }).expect(201);
  return db.privacyRequest.findUnique({ where: { code: body.code } });
};
const check = (r, by = w.recruiter) => by.post(`/staff/privacy/requests/${r.id}/identity`, { note: 'Called the number on record' }).expect(200);
const records = async (r) => (await w.admin.get(`/staff/privacy/requests/${r.id}/records`).expect(200)).body;
const keys = async (r) => (await records(r)).map((x) => `${x.type}:${x.id}`);
const recruiter = async () => { const p = await partner('FR'); await share(w, p); return p; };
const intact = async () => expect((await verifyChain(db)).ok).toBe(true);
const onDisk = (f) => fs.existsSync(path.join(config.storageDir, f.storedName));

describe('requests about personal details', () => {
  test('the public form says the same whether or not the person is known, and only staff see requests', async () => {
    const r = await ask('SEE', { name: 'Nobody Here', phone: uniquePhone() });
    expect(ymd(r.dueOn)).toBe(ymd(addDays(today(), policy.privacy.requestDays)));
    const { body } = await w.recruiter.get('/staff/privacy/requests').expect(200);
    expect(body[0]).toMatchObject({ code: r.code, late: false, status: 'OPEN' });
    await w.fin1.get('/staff/privacy/requests').expect(403);
    await browser().get('/staff/privacy/requests').expect(401);
    await browser().post('/your-data', { kind: 'ERASE', name: 'X' }).expect(400);
    await db.privacyRequest.update({ where: { id: r.id }, data: { dueOn: addDays(today(), -1) } });
    expect((await w.recruiter.get('/staff/privacy/requests')).body[0].late).toBe(true);
    expect((await requestsDue(db)).map((x) => x.code)).toEqual([r.code]);
  });

  test('nothing happens before the identity check, and a request cannot be closed undone', async () => {
    const p = await recruiter();
    const who = person();
    await agreed(w, p, who);
    const r = await ask('SEE', who);
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/copy`, { records: await keys(r) }).expect(409);
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/close`, { note: 'Done with it' }).expect(409);
    await check(r);
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/close`, { note: 'Done with it' }).expect(409);
    const { body } = await w.recruiter.post(`/staff/privacy/requests/${r.id}/copy`, { records: await keys(r) }).expect(200);
    for (const x of [who.name, who.phone, who.email, p.partner.code, 'Sales Manager', 'nobody outside TeamLink']) expect(body.text).toContain(x);
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/close`, { note: 'Sent by email' }).expect(200);
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/close`, { note: 'Sent by email' }).expect(409);
  });

  test('records outside the request are refused, and a recruiter cannot copy a partner', async () => {
    const p = await recruiter();
    const other = await agreed(w, p, person());
    const who = person();
    await agreed(w, p, who);
    const r = await ask('SEE', who);
    await check(r);
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/copy`, { records: [`CANDIDATE:${other.candidateId}`] }).expect(400);
    const mine = await ask('SEE', p.partner);
    await check(mine);
    await w.recruiter.post(`/staff/privacy/requests/${mine.id}/copy`, { records: await keys(mine) }).expect(403);
    expect((await w.admin.post(`/staff/privacy/requests/${mine.id}/copy`, { records: await keys(mine) }).expect(200)).body.text).toContain(p.partner.code);
  });

  test('a correction changes the candidate, and never onto someone else\'s phone', async () => {
    const p = await recruiter();
    const [who, other] = [person(), person()];
    const a = await agreed(w, p, who);
    await agreed(w, p, other);
    const r = await ask('CORRECT', who, { message: 'My name is spelt wrong' });
    await check(r);
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/correct`, { records: await keys(r), phone: other.phone }).expect(409);
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/correct`, { records: await keys(r), name: 'Anil Kumaar' }).expect(200);
    expect((await db.candidate.findUnique({ where: { id: a.candidateId } })).name).toBe('Anil Kumaar');
    expect(await db.auditLog.count({ where: { detail: { contains: 'Kumaar' } } })).toBe(0);
  });

  test('withdrawing stops every job at once', async () => {
    const p = await recruiter();
    const who = person();
    const a = await agreed(w, p, who);
    const r = await ask('WITHDRAW', who);
    await check(r);
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/withdraw`, { records: await keys(r) }).expect(200);
    expect(await db.application.findUnique({ where: { id: a.id } })).toMatchObject({ frozen: true, frozenReason: 'Candidate withdrew consent' });
    expect((await db.consentRequest.findFirst()).status).toBe('WITHDRAWN');
  });
});

describe('erasure', () => {
  test('a candidate disappears from every table and from disk, and the audit log stays whole', async () => {
    const p = await recruiter();
    const who = person({ name: 'Zubeida Farnandez', city: 'Tenkasi', note: 'Zubeida is my neighbour' });
    const a = await agreed(w, p, who);
    const file = await db.storedFile.findUnique({ where: { id: a.resumeId } });
    expect(onDisk(file)).toBe(true);
    const claim = await claimOf(a);
    await w.recruiter.post(`/staff/claims/${claim.id}/call`, { result: 'CONFIRMED', note: `Zubeida said yes on ${who.phone}` }).expect(200);
    await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to: 'SCREENING', checked: true, note: 'Farnandez looks good' }).expect(200);

    const r = await ask('ERASE', who);
    await check(r, w.admin);
    await w.admin.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(409); // checked the identity
    await w.recruiter.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(403);
    const second = await staff('SUPER_ADMIN');
    await second.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(200);
    await second.post(`/staff/privacy/requests/${r.id}/close`, { note: 'Told Zubeida by phone' }).expect(200);

    expect(await whereIs('Zubeida', 'Farnandez', who.phone, who.email, 'Tenkasi')).toEqual([]);
    expect(onDisk(file)).toBe(false);
    expect(await db.application.findUnique({ where: { id: a.id } })).toMatchObject({ stage: 'REJECTED', resumeId: null });
    expect((await db.consentRequest.findFirst()).status).toBe('GIVEN'); // that they agreed stays on record, without the address
    expect(await db.acceptance.findFirst({ where: { submissionId: { not: null } } })).toMatchObject({ ip: null, deviceId: null, userAgent: null });
    await intact();
    await refer(w, p, who).expect(201); // the same person can come back later
  });

  test('what recruiters and reviewers wrote about a candidate goes too', async () => {
    const p = await partner('FR');
    await share(w, p);
    const who = person({ name: 'Zubeida Farnandez' });
    const a = await agreed(w, p, who);
    await db.smsMessage.create({ data: { purpose: 'CONSENT', phoneKey: who.phone, subject: 'x' } });
    await p.post(`/partner/screening/${a.id}`, screeningForm({ work: `Zubeida worked at many large hospitals ${who.phone}` })).expect(201);
    await w.recruiter.post(`/staff/screening/${a.id}/checks`, { kind: 'EXPERIENCE', how: 'UAN', result: 'PASSED', reference: who.phone, note: 'Farnandez has the letters' }).expect(200);
    await browser().post('/public/report', { kind: 'MONEY', about: p.partner.code, text: 'They asked me for five thousand rupees', name: who.name, phone: who.phone }).expect(201);
    const second = await db.problemReport.findFirst();
    await w.fraud.post(`/staff/problem-reports/${second.id}/answer`, { answer: 'We spoke to the partner' }).expect(200);
    const r = await ask('ERASE', who);
    await check(r);
    await w.admin.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(200);
    await w.admin.post(`/staff/privacy/requests/${r.id}/close`, { note: 'Told by phone' }).expect(200);
    expect(await whereIs('Zubeida', 'Farnandez', who.phone, who.email)).toEqual([]);
    expect(await db.problemReport.findFirst()).toMatchObject({ contactEnc: null, text: 'They asked me for five thousand rupees' });
    await intact();
  });

  test('someone who said no is erased too, and the warning to the partner keeps no name', async () => {
    const p = await recruiter();
    const who = person({ name: 'Zubeida Farnandez' });
    const a = await agreed(w, p, who);
    await w.recruiter.post(`/staff/claims/${(await claimOf(a)).id}/call`, { result: 'UNKNOWN', note: 'Zubeida does not know him' }).expect(200);
    const kase = await db.fraudCase.findFirst();
    const r = await ask('ERASE', who);
    await check(r);
    expect((await records(r))[0].blocks).toEqual([`fraud case ${kase.code} is open`]);
    await w.admin.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(409);
    await w.fraud.post(`/staff/fraud/${kase.id}/decide`, { confirmed: false, decision: 'An honest mistake in the phone number' }).expect(200);
    await w.admin.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(200);
    await w.admin.post(`/staff/privacy/requests/${r.id}/close`, { note: 'Told by phone' }).expect(200);
    expect(await whereIs('Zubeida', 'Farnandez', who.phone, who.email)).toEqual([]);
    await intact();
  });

  test('after a joining, the tax records stay until 8 financial years are over, then go', async () => {
    const p = await recruiter();
    const who = person({ name: 'Zubeida Farnandez' });
    const a = await joined(w, p, { who });
    const inv = await invoice(w, a);
    const proof = await db.storedFile.findUnique({ where: { id: a.joiningProofId } });
    const r = await ask('ERASE', who);
    await check(r);
    await w.admin.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(200);
    await w.admin.post(`/staff/privacy/requests/${r.id}/close`, { note: 'Told by phone' }).expect(200);
    expect(await whereIs(who.phone, who.email)).toEqual([]);
    expect(await whereIs('Farnandez')).toEqual(['Candidate: Farnandez']);
    const c = await db.candidate.findUnique({ where: { id: a.candidateId } });
    expect(c.keepUntil).toEqual(taxKeepUntil(a.joiningDate));
    expect(await db.clientInvoice.findUnique({ where: { id: inv.id } })).toMatchObject({ total: inv.total });
    expect(onDisk(proof)).toBe(true);
    await runRetention();
    expect(onDisk(proof)).toBe(true);
    await travel(addDays(c.keepUntil, 2));
    await runRetention();
    expect(await whereIs('Farnandez')).toEqual([]);
    expect(onDisk(proof)).toBe(false);
    await intact();
  });

  test('8 financial years run from the end of the year of the record', () => {
    expect(ymd(taxKeepUntil(new Date('2027-03-31')))).toBe('2035-03-31');
    expect(ymd(taxKeepUntil(new Date('2027-04-01')))).toBe('2036-03-31');
  });

  test('a partner who was never paid is erased and signed out', async () => {
    const b = browser();
    const form = { role: 'FR', name: 'Quintus Zabala', dob: '1992-02-02', phone: uniquePhone(), email: 'quintus@mail.test', city: 'Tenkasi', password: 'long enough 1', terms: true, notRelated: true };
    await b.post('/auth/partner/register', form).expect(201);
    await b.put('/partner/profile/tax', { pan: 'ABCPQ1234K', gstin: '36ABCPQ1234K1Z5' }).expect(200);
    await b.post('/partner/profile/bank', { holder: 'Quintus Zabala', account: '99887766554', accountAgain: '99887766554', ifsc: 'HDFC0001234', password: form.password }).expect(201);
    const r = await ask('ERASE', form);
    await check(r);
    await w.admin.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(200);
    await w.admin.post(`/staff/privacy/requests/${r.id}/close`, { note: 'Told by phone' }).expect(200);
    expect(await whereIs('Quintus', 'Zabala', form.phone, 'quintus@mail.test', 'ABCPQ1234K', 'Tenkasi')).toEqual([]);
    await b.get('/partner/profile').expect(401);
    await browser().post('/auth/partner/login', { email: form.email, password: form.password }).expect(401);
    await browser().get(`/public/verify/${(await db.partner.findFirst()).code}`).expect(404);
    await intact();
  });

  test('a paid partner keeps payment records only, and nobody is erased while money is open', async () => {
    trusted();
    const p = await recruiter();
    await readyInJune(w, p);
    const r = await ask('ERASE', p.partner);
    await check(r);
    expect((await records(r))[0].blocks[0]).toMatch(/commission is still waiting/);
    await w.admin.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(409);
    await travel('2026-06-05');
    await payRun(w, '2026-06-10');
    await w.admin.post(`/staff/privacy/requests/${r.id}/erase`, { records: await keys(r) }).expect(200);
    const row = await db.partner.findUnique({ where: { id: p.partner.id } });
    expect(row).toMatchObject({ name: p.partner.name, panHash: p.partner.panHash, phone: '', email: '', status: 'REJECTED' });
    expect(ymd(row.keepUntil)).toMatch(/-03-31$/);
    await p.get('/partner/home').expect(401);
    await travel(addDays(row.keepUntil, 2));
    expect((await runRetention()).taxRecords).toBeGreaterThan(0);
    expect(await db.partner.findUnique({ where: { id: p.partner.id } })).toMatchObject({ name: 'Erased', panEnc: null, panHash: null, keepUntil: null });
    expect(await db.payout.count({ where: { status: 'PAID' } })).toBe(1);
    expect(await db.partnerBankAccount.findFirst()).toMatchObject({ accountEnc: '', last4: '' });
    await intact();
  });
});

describe('daily clean-up', () => {
  test('resumes go first, then candidates, and people who never agreed', async () => {
    const p = await recruiter();
    const who = person({ name: 'Zubeida Farnandez' });
    const a = await agreed(w, p, who);
    const silent = person({ name: 'Yolanda Quispe' });
    await refer(w, p, silent).expect(201);
    expect(await runRetention()).toMatchObject({ resumes: 0, candidates: 0, referrals: 0 });
    await travel(addDays(new Date(), policy.privacy.resumeDays + 2));
    expect(await runRetention()).toMatchObject({ resumes: 1, candidates: 0, referrals: 1 });
    expect(await whereIs('Yolanda', silent.phone, silent.email)).toEqual([]);
    expect((await db.candidate.findUnique({ where: { id: a.candidateId } })).name).toBe(who.name);
    expect(await db.storedFile.count()).toBe(0);
    await travel(addDays(new Date(), policy.privacy.candidateDays - policy.privacy.resumeDays));
    expect(await runRetention()).toMatchObject({ candidates: 1 });
    expect(await whereIs('Zubeida', who.phone, who.email)).toEqual([]);
    expect(await runRetention()).toMatchObject({ resumes: 0, candidates: 0, referrals: 0, taxRecords: 0 });
    await intact();
  });

  test('a candidate in an open dispute is left for later', async () => {
    const p = await recruiter();
    const a = await agreed(w, p);
    await db.dispute.create({ data: { code: 'DSP-T', partnerId: p.partner.id, submissionId: (await latest()).id, reason: 'Mine' } });
    await travel(addDays(new Date(), policy.privacy.candidateDays + 2));
    expect(await runRetention()).toMatchObject({ candidates: 0, waiting: 1 });
    expect((await db.candidate.findUnique({ where: { id: a.candidateId } })).erasedAt).toBeNull();
  });
});

describe('the audit log holds no personal details', () => {
  test('names, phones, emails, PANs and GSTINs in notes are replaced, and money references are not', () => {
    expect(hideNames('Spoke to Anil kumar on +91 98480 12345, mail a.k@x.in, PAN ABCPK1234L', ['Anil Kumar'])).toBe('Spoke to [name] on [phone], mail [email], PAN [PAN]');
    expect(hideNames('GSTIN 36ABCPK1234L1Z5')).toBe('GSTIN [GSTIN]');
    expect(hideNames('INV-1: ₹1,00,000, ref 9876543210')).toBe('INV-1: ₹1,00,000, ref 9876543210');
    const hash = sha256('any file');
    expect(hideNames(`PAY-1: file ${hash}`)).toBe(`PAY-1: file ${hash}`);
  });

  test('a whole referral, with notes, leaves no name, phone, email or address of the people in it', async () => {
    const p = await partner('CR');
    const who = person({ name: 'Zubeida Farnandez' });
    const b = browser('203.0.113.77');
    await b.post(`/public/refer/${p.partner.referralCode}`, { jobId: w.job.id, ...who, consent: true }).expect(201);
    const s = await latest();
    await b.post(await consentLink(w, s.id), { agree: true }).expect(200);
    await selected(w, (await latest()).application);
    await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: `Please explain why Zubeida ${who.phone} complained` }).expect(201);
    const log = JSON.stringify(await db.auditLog.findMany());
    for (const x of ['Zubeida', 'Farnandez', who.phone, who.email, '203.0.113.77', p.partner.name, p.partner.phone, p.partner.email]) expect(log).not.toContain(x);
    expect(log).toContain(p.partner.code);
    await intact();
  });
});

describe('proof of online agreement', () => {
  test('partner rules: version, time, address and the exact text', async () => {
    const b = browser('203.0.113.9');
    const { body } = await b.get('/public/pages/terms').expect(200);
    const form = { role: 'FR', name: 'Ravi Teja', dob: '1992-02-02', phone: uniquePhone(), email: 'ravi@mail.test', password: 'long enough 1', terms: true, notRelated: true };
    await b.post('/auth/partner/register', { ...form, termsHash: 'an older text' }).expect(409);
    expect(await db.partner.count()).toBe(0);
    await b.post('/auth/partner/register', { ...form, termsHash: body.texts.en.hash }).expect(201);
    const { code } = await db.partner.findFirst();
    const [row] = (await w.recruiter.get(`/staff/privacy/acceptances?code=${code}`).expect(200)).body;
    expect(row).toMatchObject({ kind: 'PARTNER_TERMS', version: policy.partnerTermsVersion, ip: '203.0.113.9', confirmed: true, textHash: body.texts.en.hash });
    expect(sha256(row.text)).toBe(row.textHash);
    for (const [, lines] of body.texts.en.sections) for (const l of lines) expect(row.text).toContain(l);
    await w.fin1.get(`/staff/privacy/acceptances?code=${code}`).expect(403);
  });

  test('consent: the language read, once, and it can never be edited or deleted', async () => {
    const p = await recruiter();
    await refer(w, p).expect(201);
    const s = await latest();
    const link = await consentLink(w, s.id);
    const c = browser('203.0.113.10');
    const { texts } = (await c.get(link).expect(200)).body;
    await c.post(link, { agree: true, lang: 'te', textHash: texts.en.hash }).expect(409);
    expect((await latest()).outcome).toBe('WAITING');
    await c.post(link, { agree: true, lang: 'te', textHash: texts.te.hash }).expect(200);
    await c.post(link, { agree: true, lang: 'te', textHash: texts.te.hash }).expect(200);
    const rows = (await w.recruiter.get(`/staff/privacy/acceptances?code=${s.code}`).expect(200)).body;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lang: 'te', version: policy.consentNoticeVersion, ip: '203.0.113.10', confirmed: true, about: { referral: s.code, partner: p.partner.code, job: w.job.code, now: 'GIVEN' } });
    expect(rows[0].text).toBe(accepted.CANDIDATE_CONSENT.texts.te.body);
    await expect(db.acceptance.updateMany({ data: { version: 'x' } })).rejects.toThrow(/add-only/);
    await expect(db.acceptance.updateMany({ data: { ip: '1.1.1.1' } })).rejects.toThrow(/add-only/);
    await expect(db.acceptance.deleteMany()).rejects.toThrow(/add-only/);
    await expect(db.legalText.updateMany({ data: { body: 'x' } })).rejects.toThrow(/add-only/);
    await expect(db.stageEvent.updateMany({ data: { note: 'x' } })).rejects.toThrow(/add-only/);
    await expect(db.stageEvent.deleteMany()).rejects.toThrow(/add-only/);
  });

  test('a refusal is not recorded as an agreement', async () => {
    const p = await recruiter();
    await refer(w, p).expect(201);
    await consent(w, (await latest()).id, false);
    expect(await db.acceptance.count({ where: { kind: 'CANDIDATE_CONSENT' } })).toBe(0);
  });
});

test('the legal pages are public, and only staff see that they are drafts', async () => {
  const slugs = ['safety', 'earnings', 'terms', 'privacy', 'grievance', 'payments', 'use', 'cookies', 'integrity'];
  for (const s of slugs) {
    const { body } = await browser().get(`/public/pages/${s}`).expect(200);
    expect(JSON.stringify(body)).not.toMatch(/draft|lawyer|undefined|null,"undefined|\bnull\./i);
  }
  for (const s of ['safety', 'earnings']) expect(Object.keys((await browser().get(`/public/pages/${s}`)).body.texts)).toEqual(['en', 'te', 'hi']);
  await browser().get('/public/pages/constructor').expect(404);
  const { body } = await w.admin.get('/staff/privacy/pages').expect(200);
  expect(body.pages.map((p) => p.slug)).toEqual(expect.arrayContaining([...slugs, 'consent']));
  expect(body.pages.every((p) => p.reviewed === null)).toBe(true);
  expect(body.missing).toContain('GRIEVANCE_OFFICER');
});
