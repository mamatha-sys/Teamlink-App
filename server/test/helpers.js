import bcrypt from 'bcryptjs';
import request from 'supertest';
import { createApp } from '../src/app.js';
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
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
}

// A signed-in browser. post() returns the response; expect the status in the test.
export function browser(ip) {
  const agent = request.agent(app);
  const send = (method) => (path, body = {}, file) => {
    const r = agent[method](`/api${path}`).set('x-teamlink', '1');
    if (ip) r.set('x-forwarded-for', ip);
    if (!file) return r.send(body);
    for (const [k, v] of Object.entries(body)) r.field(k, String(v));
    return r.attach('file', file, 'file.pdf');
  };
  return { get: (path) => agent.get(`/api${path}`), post: send('post'), put: send('put') };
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
      code: `PTR-T${n}`, role, name: `Partner ${n}`, phone, phoneKey: phone, email, emailKey: email, status, panEnc: encrypt(pan), panHash: lookupHash('pan', pan + n), panLast4: pan.slice(-4), tdsBp: 1000,
      referralCode: `CODE${n}`, termsVersion: 't', termsAt: new Date(), ...extra,
      ...(bank ? { bankAccounts: { create: { holder: 'Test', accountEnc: encrypt(bank), accountHash: lookupHash('bank', bank), last4: bank.slice(-4), ifsc: 'HDFC0001234', status: 'VERIFIED', usableFrom: new Date(0) } } } : {}),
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
  w.client = await db.client.create({ data: { code: 'CLI-T', name: 'Bright Mills Pvt Ltd', nameKey: 'bright mills' } });
  w.job = await db.requirement.create({ data: { code: 'JOB-T', clientId: w.client.id, title: 'Sales Manager', openToAll: true, createdById: w.admin.user.id } });
  const rule = { status: 'APPROVED', guaranteeDays: 90, effectiveFrom: new Date('2020-01-01'), version: 1, createdById: w.fin1.user.id, decidedById: w.fin2.user.id };
  await db.commissionRule.createMany({ data: [
    { role: 'FR', basis: 'PERCENT_FEE', percentBp: 3000, ...rule }, { role: 'CAP', basis: 'PERCENT_FEE', percentBp: 1000, ...rule }, { role: 'CR', basis: 'FIXED', fixedAmount: 500_000, ...rule },
  ] });
  return w;
}

export const share = (w, p) => db.jobShare.create({ data: { requirementId: w.job.id, partnerId: p.partner.id } });
export const person = (extra = {}) => ({ name: 'Anil Kumar', phone: uniquePhone(), email: `person${(n += 1)}@mail.test`, consent: true, ...extra });
export const refer = (w, p, who = person()) => p.post('/partner/referrals', { jobId: w.job.id, ...who }, pdf);

// Takes the newest application from received to joined, the way staff do it.
export async function toJoined(w, { joined = daysAgo(100) } = {}) {
  const a = await db.application.findFirst({ orderBy: { createdAt: 'desc' } });
  const claim = await db.ownershipClaim.findFirst({ where: { subjectType: 'CANDIDATE', subjectId: a.candidateId, status: 'PENDING' } });
  if (claim) await w.recruiter.post(`/staff/claims/${claim.id}/decide`, { isNew: true }).expect(200);
  await consent(w, a.id, true);
  for (const to of ['SCREENING', 'INTERVIEW', 'SELECTED']) await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to }).expect(200);
  await w.recruiter.post(`/staff/applications/${a.id}/join`, { joiningDate: joined, offeredCtc: 1_200_000 }, pdf).expect(200);
  return a;
}
export async function consentLink(w, applicationId) {
  const { body } = await w.recruiter.post(`/staff/applications/${applicationId}/consent-link`).expect(200);
  return `/public/consent/${body.url.split('/').pop()}`;
}
export const consent = async (w, applicationId, agree) => browser().post(await consentLink(w, applicationId), { agree }).expect(200);

export async function invoiced(w, options = {}) {
  const a = await toJoined(w, options);
  await w.fin1.post(`/staff/applications/${a.id}/invoice`, { fee: 100_000, invoiceDate: options.joined ?? daysAgo(100) }).expect(201);
  const inv = await db.clientInvoice.findUnique({ where: { applicationId: a.id } });
  if (options.paid !== false) await w.fin1.post(`/staff/invoices/${inv.id}/payments`, { amount: 118_000, receivedOn: daysAgo(1), reference: `UTR${inv.number}` }).expect(201);
  return { app: a, inv };
}
