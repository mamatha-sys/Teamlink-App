import bcrypt from 'bcryptjs';
import request from 'supertest';
import { vi } from 'vitest';
import { createApp } from '../src/app.js';
import { policy } from '../src/config.js';
import { db } from '../src/db.js';
import { encrypt, lookupHash } from '../src/lib/crypto.js';
import { addDays, today, ymd } from '../src/lib/dates.js';
import { codeAt, newSecret, stepNow } from '../src/lib/totp.js';

export const app = createApp();
export { db };
export const PASSWORD = 'correct horse 42';
const passwordHash = bcrypt.hashSync(PASSWORD, 4);
export const pdf = Buffer.from('%PDF-1.4 test file');
export const daysAgo = (n) => ymd(addDays(today(), -n));

export async function wipe() {
  const tables = await db.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  vi.useRealTimers();
  policy.trustHoldDays.NEW = 30;
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
}

// Moves the server's clock (dates only) and keeps everyone signed in.
export async function travel(date) {
  vi.useFakeTimers({ toFake: ['Date'], now: typeof date === 'string' ? new Date(`${date}T06:00:00Z`) : date });
  await db.session.updateMany({ data: { lastSeenAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000) } });
}

// A signed-in browser with its own address. post() returns the response; expect the status in the test.
let nets = 0;
export function browser(ip = `10.1.${Math.floor((nets += 1) / 250)}.${nets % 250}`) {
  const agent = request.agent(app);
  const send = (method) => (path, body = {}, file) => {
    const r = agent[method](`/api${path}`).set('x-teamlink', '1').set('x-forwarded-for', ip);
    if (!file) return r.send(body);
    for (const [k, v] of Object.entries(body)) r.field(k, String(v));
    return r.attach('file', file, 'file.pdf');
  };
  return { ip, get: (path) => agent.get(`/api${path}`).set('x-forwarded-for', ip), post: send('post'), put: send('put') };
}

let n = 0;
export const uniquePhone = () => `9${String(100_000_000 + (n += 1) * 7_919).slice(-9)}`;

export async function staff(role, extra = {}) {
  const secret = newSecret();
  const email = `${role.toLowerCase()}${(n += 1)}@teamlink.test`;
  const user = await db.user.create({ data: { name: `${role} ${n}`, email, role, passwordHash, mfaSecretEnc: encrypt(secret), mfaEnabledAt: new Date(), ...extra } });
  const b = browser();
  await b.post('/auth/staff/login', { email, password: PASSWORD }).expect(200);
  await b.post('/auth/staff/code', { code: codeAt(secret, stepNow()) }).expect(200);
  return { ...b, user, secret };
}

const LETTERS = 'ABCDEFGHIJ';
export async function partner(role, { status = 'ACTIVE', bank = String(10_000_000_000 + (n += 1)), ...extra } = {}) {
  const phone = uniquePhone();
  const email = `${role.toLowerCase()}${(n += 1)}@partner.test`;
  const pan = `ABCP${LETTERS[n % 10]}${String(1000 + n).slice(-4)}K`;
  const row = await db.partner.create({
    data: {
      code: `PTR-T${n}`, role, name: `Partner ${n}`, phone, phoneKey: phone, email, emailKey: email, status, panEnc: encrypt(pan), panHash: lookupHash('pan', pan + n), panLast4: pan.slice(-4), tdsBp: 200, dob: new Date('1990-01-01'), declaredAt: new Date(), verifiedAt: new Date(),
      referralCode: `CODE${n}`, termsVersion: 't', termsAt: new Date(), ...extra,
      ...(bank ? { bankAccounts: { create: { holder: 'Test', accountEnc: encrypt(bank), accountHash: lookupHash('bank', bank), last4: bank.slice(-4), ifsc: 'HDFC0001234', status: 'VERIFIED', nameAtBank: `Partner ${n}`, usableFrom: new Date(0) } } } : {}),
    },
  });
  const user = await db.user.create({ data: { name: row.name, email, role, passwordHash, partnerId: row.id } });
  const b = browser();
  await b.post('/auth/partner/login', { email, password: PASSWORD }).expect(200);
  return { ...b, partner: row, user };
}

export async function world() {
  await wipe();
  const w = { admin: await staff('SUPER_ADMIN'), recruiter: await staff('RECRUITER'), fin1: await staff('FINANCE'), fin2: await staff('FINANCE'), fraud: await staff('FRAUD_REVIEWER') };
  w.client = await db.client.create({ data: { code: 'CLI-T', name: 'Bright Mills Pvt Ltd', nameKey: 'bright mills', pan: 'AABCB1234M', gstin: '36AABCB1234M1Z5' } });
  await agreement(w);
  w.job = await job(w);
  return w;
}

// Terms already signed and approved; the approval steps have their own tests.
export async function agreement(w, extra = {}) {
  const last = await db.clientAgreement.findFirst({ where: { clientId: w.client.id }, orderBy: { version: 'desc' } });
  return db.clientAgreement.create({ data: { clientId: w.client.id, version: (last?.version ?? 0) + 1, signedOn: new Date('2020-01-01'), fileId: 'f', feeBp: 833, replacementDays: 90, paymentDays: 30, referralShareBp: 2000, status: 'APPROVED', createdById: w.fin1.user.id, decidedById: w.admin.user.id, decidedAt: new Date(), ...extra } });
}
export const job = (w, extra = {}) => db.requirement.create({ data: { code: `JOB-T${(n += 1)}`, clientId: w.client.id, title: 'Sales Manager', ctcFrom: 120_000_000, ctcTo: 150_000_000, openToAll: true, createdById: w.admin.user.id, ...extra } });
// A client partner who already owns the client.
export const owns = (w, p, clockStart, extra = {}) => db.ownershipClaim.create({ data: { subjectType: 'CLIENT', subjectId: w.client.id, partnerId: p.partner.id, status: 'ACTIVE', clockStart: new Date(clockStart), endsAt: new Date('2036-01-01'), ...extra } });

export const share = (w, p, jobId = w.job.id) => db.jobShare.create({ data: { requirementId: jobId, partnerId: p.partner.id } });
export const person = (extra = {}) => ({ name: `Anil Kumar ${'abcdefghij'[(n += 1) % 10]}${n}`, dob: '1995-05-05', phone: uniquePhone(), email: `person${n}@mail.test`, accept: true, spoken: true, ...extra });
export const refer = (w, p, who = person(), jobId = w.job.id) => p.post('/partner/referrals', { jobId, ...who }, pdf);

export async function consentLink(w, submissionId) {
  const { body } = await w.recruiter.post(`/staff/submissions/${submissionId}/consent-link`).expect(200);
  return `/public/consent/${body.url.split('/').pop()}`;
}
export const consent = async (w, submissionId, agree = true) => browser().post(await consentLink(w, submissionId), { agree }).expect(200);
export const latest = () => db.submission.findFirst({ orderBy: { code: 'desc' }, include: { application: true } });
export const claimOf = (a) => db.ownershipClaim.findFirst({ where: { subjectType: 'CANDIDATE', subjectId: a.candidateId, partnerId: a.partnerId }, orderBy: { startsAt: 'desc' } });

// A partner's candidate who agreed.
export async function agreed(w, p, who, jobId) {
  await refer(w, p, who, jobId).expect(201);
  await consent(w, (await latest()).id);
  return (await latest()).application;
}
export async function selected(w, a) {
  const claim = await claimOf(a);
  if (claim.status === 'PENDING') await w.recruiter.post(`/staff/claims/${claim.id}/call`, { result: 'CONFIRMED', note: 'Knows the partner, paid nothing' }).expect(200);
  for (const to of ['SCREENING', 'INTERVIEW', 'SELECTED']) await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to, checked: true, note: 'Documents seen' }).expect(200);
}
// From sent to joined, the way staff do it.
export async function joined(w, p, { on = daysAgo(100), ctc = 1_200_000, tier = '', who, jobId, replacementFor = '' } = {}) {
  const a = await agreed(w, p, who, jobId);
  await selected(w, a);
  await w.recruiter.post(`/staff/applications/${a.id}/join`, { joiningDate: on, offeredCtc: ctc, tier: tier || (p.partner.role === 'FR' ? 'SOURCING' : ''), replacementFor }, pdf).expect(200);
  return db.application.findUnique({ where: { id: a.id } });
}
export async function invoice(w, a, on = ymd(a.joiningDate)) {
  const { body } = await w.fin1.post(`/staff/applications/${a.id}/invoice`, { invoiceDate: on }).expect(201);
  return db.clientInvoice.findUnique({ where: { id: body.id } });
}
// Money from the client, in paise with GST, found on the bank statement.
export async function receive(w, inv, { part = 1, on = daysAgo(1), match = true } = {}) {
  const { body } = await w.fin1.post(`/staff/invoices/${inv.id}/payments`, { received: Math.round(inv.total * part) / 100, receivedOn: on, reference: `UTR${(n += 1)}00` }).expect(201);
  if (match) await w.admin.post(`/staff/payments/${body.id}/match`).expect(200);
  return body.id;
}
export const confirmStay = (w, a) => w.recruiter.post(`/staff/applications/${a.id}/guarantee`, { note: 'HR confirmed by email' }).expect(200);
export const entries = (where = {}) => db.commissionEntry.findMany({ where, orderBy: { createdAt: 'asc' } });

// Finance prepares, the Super Admin approves, Finance pays.
export async function payRun(w, on) {
  const { body } = await w.fin1.post('/staff/runs').expect(201);
  await w.admin.post(`/staff/runs/${body.id}/approve`).expect(200);
  await travel(on);
  const payouts = await db.payout.findMany({ where: { runId: body.id, status: 'APPROVED' } });
  for (const p of payouts) await w.fin1.post(`/staff/payouts/${p.id}/pay`, { paidOn: on, reference: `NEFT${p.number}` }).expect(200);
  return payouts;
}
// A joining on 1 March, paid by the client on the 15th, with every check done by 5 June.
export async function readyInJune(w, p, options = {}) {
  await travel('2026-03-01');
  const a = await joined(w, p, { on: '2026-03-01', ...options });
  const inv = await invoice(w, a);
  await travel('2026-03-16');
  await receive(w, inv, { on: '2026-03-15' });
  await travel('2026-05-30');
  await confirmStay(w, a);
  return { a, inv };
}
// Lets new partners be paid like trusted ones, until wipe().
export const trusted = () => { policy.trustHoldDays.NEW = 0; };
