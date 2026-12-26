// V2 section 10.6: the 18 things the system must never allow. Each test tries to do it, through the API
// and, where the database is the last defence, with SQL as the application's own database user.
import fs from 'node:fs';
import request from 'supertest';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { encrypt, lookupHash } from '../src/lib/crypto.js';
import { addDays } from '../src/lib/dates.js';
import { staffRouter } from '../src/routes/staff.js';
import { conductStaff } from '../src/routes/conduct.js';
import { controlsRouter } from '../src/routes/controls.js';
import {
  agreed, agreement, app, claimOf, confirmStay, consent, consentLink, browser, daysAgo, db, entries, invoice, job, joined, latest, owns, partner, PASSWORD, payRun, pdf, person, readyInJune, receive, refer, selected, sendToBank, share, staff, travel, trusted, uniquePhone, world,
} from './helpers.js';

let w;
beforeEach(async () => { w = await world(); });
afterAll(() => db.$disconnect());

const sql = (text, ...values) => db.$executeRawUnsafe(text, ...values);
const refused = (promise, why) => expect(promise).rejects.toThrow(why);
const sum = (rows) => rows.reduce((n, e) => n + e.amount, 0);
const codes = async (requests) => (await Promise.all(requests)).map((r) => r.status).sort();
const addLine = ({ id, createdAt, ...copy }, change) => db.commissionEntry.create({ data: { ...copy, idempotencyKey: `forged-${Math.random()}`, ...change } });
// A run on 5 June with one payment, not approved yet.
async function prepared(p, options) {
  trusted();
  const { a, inv } = await readyInJune(w, p, options);
  await travel('2026-06-05');
  const { body } = await w.fin1.post('/staff/runs').expect(201);
  return { a, inv, run: body.id, payout: await db.payout.findFirst({ where: { runId: body.id } }) };
}
const pay = (id, reference = 'NEFT-X1') => ({ paidOn: '2026-06-10', reference, id });
const markPaid = (id) => sql(`UPDATE "Payout" SET "status" = 'PAID', "paidById" = 'x', "paidOn" = '2026-06-10', "reference" = 'SQL-1' WHERE "id" = $1`, id);

test('1. no payment line without joining proof, a finished guarantee and money matched at the bank', async () => {
  trusted();
  const p = await partner('CR');
  await travel('2026-03-01');
  const a = await agreed(w, p);
  await selected(w, a);
  const join = { joiningDate: '2026-03-01', offeredCtc: 1_200_000 };
  await w.recruiter.post(`/staff/applications/${a.id}/join`, join).expect(400); // no proof
  await w.recruiter.post(`/staff/applications/${a.id}/join`, join, pdf).expect(200);
  const inv = await invoice(w, await db.application.findUnique({ where: { id: a.id } }));
  await w.fin1.post(`/staff/invoices/${inv.id}/payments`, { received: 100, receivedOn: '2026-03-01', reference: '' }).expect(400);
  const payment = await receive(w, inv, { on: '2026-03-01', match: false });
  await travel('2026-06-05');
  await confirmStay(w, a);
  await w.fin1.post('/staff/runs').expect(409); // not matched
  const line = { applicationId: a.id, partnerId: p.partner.id, kind: 'REFERRAL', type: 'EARNED', amount: 1000, rateBp: 2000, netFee: inv.fee, receivedOn: new Date('2026-03-01'), holdUntil: new Date('2026-05-30') };
  await refused(addLine(line, { paymentId: payment }), /matched with the bank/);
  await refused(addLine(line), /matched with the bank/);

  await w.admin.post(`/staff/payments/${payment}/match`).expect(200);
  // Someone else's joining: money is there, but the guarantee is not over.
  const early = await joined(w, await partner('CR'), { on: '2026-06-01' });
  await receive(w, await invoice(w, early), { on: '2026-06-01' });
  const { body } = await w.fin1.post('/staff/runs').expect(201);
  const payouts = await db.payout.findMany({ include: { lines: { include: { entry: true } } } });
  expect(payouts.flatMap((x) => x.lines.map((l) => l.entry.applicationId))).toEqual([a.id]);
  const [waiting] = await entries({ applicationId: early.id });
  const bank = await db.partnerBankAccount.findFirst({ where: { partnerId: waiting.partnerId } });
  const forged = (lines, gross = waiting.amount) => db.payout.create({ data: { number: 'PAY-X', runId: body.id, partnerId: waiting.partnerId, bankAccountId: bank.id, gross, gst: 0, tds: 0, net: gross, lines: { create: lines } } });
  await refused(forged([{ entryId: waiting.id, amount: waiting.amount }]), /cannot be paid yet/);
  await refused(forged([]), /sum of its commission lines/);
  await refused(db.payoutLine.create({ data: { payoutId: payouts[0].id, entryId: waiting.id, amount: waiting.amount } }), /cannot be paid yet/); // in another partner's payment
  await refused(sql('UPDATE "Application" SET "guaranteeEnd" = \'2026-06-02\' WHERE "id" = $1', early.id), /written once/);
});

test('2. commissions on one joining never pass 50% of the net fee, manual lines included', async () => {
  await w.recruiter.post(`/staff/clients/${w.client.id}/agreements`, { signedOn: daysAgo(1), feePercent: 10, replacementDays: 90, paymentDays: 30, referralSharePercent: 30, capPlan: 'FLAT', capFlatPercent: 25, capDisclosure: true }, pdf).expect(400);
  await agreement(w, { capPlan: 'STEP', capLevel: 3 });
  await w.admin.post(`/staff/jobs/${w.job.id}/share`, { percent: 30, reason: 'Hard to fill' }).expect(400); // 30 + 25
  const [cap, fr] = [await partner('CAP'), await partner('FR')];
  await share(w, fr);
  await owns(w, cap, daysAgo(200));
  const inv = await invoice(w, await joined(w, fr, { tier: 'FULL_CYCLE' })); // 35 + 25
  await receive(w, inv);
  const rows = await entries();
  expect(sum(rows)).toBe(inv.fee / 2);
  // A manual line, by itself and hidden behind a deduction of another kind.
  for (const type of ['EARNED', 'RELEASE']) await refused(addLine(rows[0], { type, amount: 1000, partnerId: (await partner('CR')).partner.id }), /above 50%/);
  await refused(sql('UPDATE "ClientAgreement" SET "referralShareBp" = 4500'), /locked/);
  await refused(sql('UPDATE "Requirement" SET "referralShareBp" = 9000'), /approved rate change/);
});

test('3. a partner never gets more than the rate times the net fee collected', async () => {
  const p = await partner('CR');
  const a = await joined(w, p);
  const inv = await invoice(w, a);
  // Two halves recorded, then half of the invoice credited before anyone matches the money.
  const [one, two] = [await receive(w, inv, { part: 0.5, match: false }), await receive(w, inv, { part: 0.5, match: false })];
  const { body } = await w.fin1.post(`/staff/invoices/${inv.id}/credits`, { amount: inv.total / 200, reason: 'Half refunded' }).expect(201);
  await w.admin.post(`/staff/credits/${body.id}/approve`).expect(200);
  expect(await codes([one, two].map((id) => w.admin.post(`/staff/payments/${id}/match`)))).toEqual([200, 200]);
  const rows = await entries();
  expect(sum(rows)).toBe(inv.fee * 0.5 * 0.2); // half is all TeamLink keeps
  // A second credit note takes back the same part of what was really earned.
  const again = await w.fin1.post(`/staff/invoices/${inv.id}/credits`, { amount: inv.total / 400, reason: 'Another quarter' }).expect(201);
  await w.admin.post(`/staff/credits/${again.body.id}/approve`).expect(200);
  expect(sum(await entries())).toBe(inv.fee * 0.25 * 0.2);

  await refused(addLine(rows[0], { type: 'RELEASE', amount: 1000 }), /above the rate/);
  const other = await receive(w, await invoice(w, await joined(w, p)));
  await refused(addLine(rows[0], { paymentId: other }), /above (50%|the rate)/); // money of another invoice
  await refused(addLine(rows[0], { rateBp: 5000, amount: rows[0].netFee / 2, paymentId: other }), /above the rate|above 50%/);
  await refused(sql('UPDATE "Application" SET "referralBp" = 5000 WHERE "id" = $1', a.id), /written once/);
});

test('4. one joining, partner and client payment are paid once', async () => {
  const p = await partner('CR');
  const { payout, run, inv } = await prepared(p);
  const [line] = await entries();
  await refused(addLine(line), /Unique|paymentId/);
  expect(await codes([w.fin1, w.fin2].map((f) => f.post('/staff/runs')))).toEqual([409, 409]);
  const other = await db.payoutRun.create({ data: { number: 'RUN-X', runOn: new Date('2026-06-10'), cutoff: new Date('2026-06-05'), preparedById: 'x', status: 'CANCELLED' } });
  const twice = () => db.payout.create({ data: { number: `PAY-${Math.random()}`, runId: other.id, partnerId: p.partner.id, bankAccountId: payout.bankAccountId, gross: line.amount, gst: 0, tds: 0, net: line.amount, lines: { create: [{ entryId: line.id, amount: line.amount }] } } });
  await refused(twice(), /Unique/);
  await refused(sql('DELETE FROM "PayoutLine"'), /add-only/);
  await w.admin.post(`/staff/runs/${run}/approve`).expect(200);
  await travel('2026-06-10');
  await sendToBank(w, run);
  const { id, ...body } = pay(payout.id);
  expect(await codes([w.fin1.post(`/staff/payouts/${id}/pay`, body), w.fin2.post(`/staff/payouts/${id}/pay`, { ...body, reference: 'NEFT-X2' })])).toEqual([200, 409]);
  await w.fin1.post('/staff/runs').expect(409);
  await w.fin1.post(`/staff/payouts/${id}/remove`, { reason: 'Pay again' }).expect(409);
  await refused(sql(`UPDATE "Payout" SET "status" = 'CANCELLED'`), /finished payment/);
  // Two raw writes at the same moment, once the first line was taken out.
  await sql('UPDATE "PayoutLine" SET "active" = false');
  const results = await Promise.allSettled([twice(), twice(), twice()]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  await refused(sql('UPDATE "PayoutLine" SET "active" = true'), /stays out/);
  await refused(sql('DELETE FROM "ClientPayment" WHERE "invoiceId" = $1', inv.id), /add-only/);
});

test('4b. three requests to match one payment, or to prepare the month, write one of each', async () => {
  trusted();
  const p = await partner('CR');
  await travel('2026-03-01');
  const a = await joined(w, p, { on: '2026-03-01' });
  const payment = await receive(w, await invoice(w, a), { on: '2026-03-01', match: false });
  expect(await codes([1, 2, 3].map(() => w.admin.post(`/staff/payments/${payment}/match`)))).toEqual([200, 409, 409]);
  expect(await entries()).toHaveLength(1);
  await travel('2026-06-05');
  await confirmStay(w, a);
  expect(await codes([w.fin1, w.fin2, w.admin].map((f) => f.post('/staff/runs')))).toEqual([201, 409, 409]);
  expect(await db.payoutLine.count()).toBe(1);
});

test('5. nobody approves a record they created', async () => {
  const second = await staff('SUPER_ADMIN');
  await w.admin.post(`/staff/clients/${w.client.id}/agreements`, { signedOn: daysAgo(1), feePercent: 10, replacementDays: 90, paymentDays: 30, referralSharePercent: 20, capPlan: 'NONE' }, pdf).expect(201);
  const draft = await db.clientAgreement.findFirst({ where: { status: 'DRAFT' } });
  await w.admin.post(`/staff/agreements/${draft.id}/decide`, { approve: true }).expect(409);
  await refused(sql(`UPDATE "ClientAgreement" SET "status" = 'APPROVED' WHERE "id" = $1`, draft.id), /decided/); // approved by nobody
  await refused(sql(`UPDATE "ClientAgreement" SET "status" = 'APPROVED', "decidedById" = "createdById" WHERE "id" = $1`, draft.id), /two_people/);
  await refused(sql(`UPDATE "ClientAgreement" SET "createdById" = 'x' WHERE "id" = $1`, draft.id), /locked/);

  const inv = await invoice(w, await joined(w, await partner('CR')));
  const { body: paid } = await w.admin.post(`/staff/invoices/${inv.id}/payments`, { received: inv.total / 100, receivedOn: daysAgo(1), reference: 'UTR-OWN' }).expect(201);
  await w.admin.post(`/staff/payments/${paid.id}/match`).expect(409);
  await refused(sql('UPDATE "ClientPayment" SET "matchedAt" = now()'), /matched/);
  await refused(sql('UPDATE "ClientPayment" SET "matchedAt" = now(), "matchedById" = "recordedById"'), /two_people/);
  await second.post(`/staff/payments/${paid.id}/match`).expect(200);
  const { body: credit } = await w.admin.post(`/staff/invoices/${inv.id}/credits`, { amount: 100, reason: 'Goodwill' }).expect(201);
  await w.admin.post(`/staff/credits/${credit.id}/approve`).expect(409);
  await refused(sql(`UPDATE "CreditNote" SET "createdById" = 'x', "approvedById" = "createdById", "approvedAt" = now()`), /locked/);

  const p = await partner('CR', { bank: null });
  const b = await db.partnerBankAccount.create({ data: { partnerId: p.partner.id, holder: 'x', accountEnc: encrypt('1'), accountHash: 'h1', last4: '1111', ifsc: 'HDFC0001234' } });
  await w.admin.post(`/staff/bank-accounts/${b.id}/check`, { nameAtBank: p.partner.name }).expect(200);
  await w.admin.post(`/staff/bank-accounts/${b.id}/decide`, { approve: true, note: 'Called' }).expect(409);
  await refused(sql(`UPDATE "PartnerBankAccount" SET "checkedById" = 'x' WHERE "id" = $1`, b.id), /written once/);

  await w.admin.post(`/staff/jobs/${w.job.id}/share`, { percent: 25, reason: 'Hard to fill' }).expect(200);
  const o = await db.rateChange.findFirst();
  await w.admin.post(`/staff/rates/${o.id}/decide`, { approve: true }).expect(409);
  await refused(sql(`UPDATE "RateChange" SET "status" = 'APPROVED', "decidedById" = "createdById", "decidedAt" = now()`), /two_people/);
});

test('5b. nobody approves the payment run they prepared, or pays the one they approved', async () => {
  const second = await staff('SUPER_ADMIN');
  trusted();
  await readyInJune(w, await partner('CR'));
  await travel('2026-06-05');
  const { body: run } = await w.admin.post('/staff/runs').expect(201);
  await w.admin.post(`/staff/runs/${run.id}/approve`).expect(409);
  await refused(sql(`UPDATE "PayoutRun" SET "preparedById" = 'x'`), /locked/);
  expect(await codes([w.admin, second].map((u) => u.post(`/staff/runs/${run.id}/approve`)))).toEqual([200, 409]);
  await travel('2026-06-10');
  await sendToBank(w, run.id);
  const { id, ...body } = pay((await db.payout.findFirst()).id);
  await second.post(`/staff/payouts/${id}/pay`, body).expect(409);
  await refused(sql(`UPDATE "Payout" SET "status" = 'PAID', "paidById" = $1, "paidOn" = '2026-06-10', "reference" = 'S1'`, second.user.id), /conditions/);
});

test('6. times come from the server, and nobody can change them', async () => {
  const old = '2020-01-01T00:00:00.000Z';
  const p = await partner('CR');
  const before = Date.now();
  await refer(w, p, person({ createdAt: old, acceptedAt: old })).expect(201);
  const s = await latest();
  expect(s.acceptedAt.getTime()).toBeGreaterThanOrEqual(before);
  await browser().post(await consentLink(w, s.id), { agree: true, respondedAt: old }).expect(200);
  const c = await db.consentRequest.findFirst();
  expect(c.respondedAt.getTime()).toBeGreaterThanOrEqual(before);
  for (const [table, column] of [
    ['Submission', 'acceptedAt'], ['Submission', 'createdAt'], ['ConsentRequest', 'respondedAt'], ['ConsentRequest', 'createdAt'], ['OwnershipClaim', 'startsAt'], ['OwnershipClaim', 'createdAt'], ['Application', 'createdAt'], ['Candidate', 'createdAt'],
    ['Partner', 'createdAt'], ['Partner', 'verifiedAt'], ['PartnerBankAccount', 'usableFrom'], ['ClientAgreement', 'decidedAt'], ['StoredFile', 'createdAt'],
  ]) await refused(sql(`UPDATE "${table}" SET "${column}" = '2020-01-01'`), /locked|written once/);
  for (const table of ['StageEvent', 'AuditLog']) await refused(sql(`UPDATE "${table}" SET "${table === 'AuditLog' ? 'at' : 'createdAt'}" = '2020-01-01'`), /add-only/);
});

test('6b. withdrawing consent keeps the time and place of the yes', async () => {
  await refer(w, await partner('CR')).expect(201);
  const link = await consentLink(w, (await latest()).id);
  await browser('10.7.7.1').post(link, { agree: true }).expect(200);
  const yes = await db.consentRequest.findFirst();
  await browser('10.7.7.2').post(link, { agree: false }).expect(200);
  const now = await db.consentRequest.findFirst();
  expect(now).toMatchObject({ status: 'WITHDRAWN', respondedAt: yes.respondedAt, ip: '10.7.7.1' });
  expect(now.withdrawnAt).toBeInstanceOf(Date);
});

test('7. a rate change never touches a referral that was already sent', async () => {
  const p = await partner('CR');
  const a = await agreed(w, p);
  const second = await staff('SUPER_ADMIN');
  await w.admin.post(`/staff/jobs/${w.job.id}/share`, { percent: 10, reason: 'Budget cut' }).expect(200);
  await second.post(`/staff/rates/${(await db.rateChange.findFirst()).id}/decide`, { approve: true }).expect(200);
  await agreement(w, { referralShareBp: 500, replacementDays: 30 });
  await selected(w, a);
  await w.recruiter.post(`/staff/applications/${a.id}/join`, { joiningDate: daysAgo(0), offeredCtc: 1_200_000 }, pdf).expect(200);
  expect(await db.application.findUnique({ where: { id: a.id } })).toMatchObject({ referralBp: 2000, replacementDays: 90 });
  await refer(w, p).expect(201);
  expect(await latest()).toMatchObject({ shareBp: 1000, replacementDays: 30 });
  await refused(sql('UPDATE "Submission" SET "shareBp" = 500'), /locked/);
  await refused(sql('UPDATE "Submission" SET "agreementId" = (SELECT "id" FROM "ClientAgreement" ORDER BY "version" DESC LIMIT 1)'), /locked/);
  await refused(sql('UPDATE "Application" SET "replacementDays" = 30'), /locked/);
  await refused(sql('UPDATE "Application" SET "referralBp" = 500'), /written once/);
});

test('8. one candidate phone or email has one owner at a time', async () => {
  const [p, q] = [await partner('CR'), await partner('CR')];
  // Both send the same person before anyone agrees, and both links are answered at the same moment.
  const who = person();
  await refer(w, p, who).expect(201);
  const one = await consentLink(w, (await latest()).id);
  await refer(w, q, who).expect(201);
  const two = await consentLink(w, (await latest()).id);
  await Promise.all([one, two].map((l) => browser().post(l, { agree: true })));
  const live = { status: { in: ['PENDING', 'ACTIVE'] } };
  expect(await db.ownershipClaim.count({ where: live })).toBe(1);
  const [owner, other] = (await db.ownershipClaim.findFirst({ where: live })).partnerId === p.partner.id ? [p, q] : [q, p];

  // The owner sends the same email with a second phone. The other partner then tries that phone.
  const jobs = [await job(w), await job(w)];
  const phone = uniquePhone();
  await agreed(w, owner, { ...who, phone }, jobs[0].id);
  await refer(w, other, person({ phone }), jobs[1].id).expect(409);
  expect(await db.ownershipClaim.count({ where: live })).toBe(1);

  const c = await db.candidate.findFirst();
  const claim = () => db.ownershipClaim.create({ data: { subjectType: 'CANDIDATE', subjectId: c.id, partnerId: other.partner.id, endsAt: new Date('2030-01-01') } });
  await refused(claim(), /Unique/);
  await sql('UPDATE "OwnershipClaim" SET "status" = \'REVOKED\'');
  expect((await Promise.allSettled([claim(), claim(), claim()])).filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const { id, code, createdAt, ...copy } = c;
  await refused(db.candidate.create({ data: { ...copy, code: 'CAN-X', emailKey: 'other' } }), /Unique/);
});

test("8b. one person's phone with another person's email does not give a second owner", async () => {
  const [p, q] = [await partner('CR'), await partner('CR')];
  const [x, y] = [person(), person()];
  await refer(w, q, { ...x, email: y.email }, (await job(w)).id).expect(201); // waits for an answer
  const mixed = (await latest()).id;
  await agreed(w, p, y); // meanwhile the owner of that email says yes to someone else
  await consent(w, mixed);
  expect(await db.submission.findUnique({ where: { id: mixed } })).toMatchObject({ outcome: 'DUPLICATE' });
  expect(await db.ownershipClaim.count()).toBe(1);
});

test("9. a partner cannot claim someone in TeamLink's own database", async () => {
  const p = await partner('CR');
  const known = person();
  const add = (who, on) => w.recruiter.post('/staff/internal-contacts', { rows: `${who.phone},,${on}` }).expect(200);
  await add(known, daysAgo(3));
  await refer(w, p, known).expect(409);
  // The same person with another phone, but the email TeamLink knows.
  await w.recruiter.post('/staff/internal-contacts', { rows: `,${known.email},${daysAgo(3)}` }).expect(200);
  await refer(w, p, { ...known, phone: uniquePhone() }).expect(409);
  // TeamLink's list is updated between the referral and the answer.
  const late = person();
  await refer(w, p, late).expect(201);
  const s = await latest();
  await add(late, daysAgo(10));
  await consent(w, s.id);
  expect(await latest()).toMatchObject({ outcome: 'DUPLICATE', applicationId: null });
  expect(await db.ownershipClaim.count()).toBe(0);
  // SQL.
  const c = await db.candidate.create({ data: { code: 'CAN-X', name: 'x', nameKey: 'x', dob: new Date('1990-01-01'), phone: known.phone, phoneKey: known.phone, email: known.email, emailKey: known.email } });
  await refused(db.ownershipClaim.create({ data: { subjectType: 'CANDIDATE', subjectId: c.id, partnerId: p.partner.id, endsAt: new Date('2030-01-01') } }), /already knows/);
  // Contact after the referral, because of it, does not take the candidate away.
  const fine = await agreed(w, p);
  expect((await claimOf(fine)).status).toBe('PENDING');
});

test('10. a bank account and a PAN belong to one partner, and never to an employee', async () => {
  const [p, q] = [await partner('CR', { bank: null, panHash: null, status: 'PENDING' }), await partner('CR', { bank: null, panHash: null, status: 'PENDING' })];
  const bank = (account) => ({ holder: 'Any name', account, accountAgain: account, ifsc: 'HDFC0001234', password: PASSWORD });
  expect(await codes([p, q].map((x) => x.post('/partner/profile/bank', bank('50100011112222'))))).toEqual([201, 409]);
  expect(await codes([p, q].map((x) => x.put('/partner/profile/tax', { pan: 'ABCPK1234L' })))).toEqual([200, 409]);

  await w.admin.post('/staff/users', { name: 'New Person', email: 'new@teamlink.test', phone: uniquePhone(), role: 'RECRUITER', salaryAccount: '50100099998888', pan: 'ZZZPK1234L', password: PASSWORD }).expect(201);
  const free = await partner('CR', { bank: null, panHash: null, status: 'PENDING' });
  await free.post('/partner/profile/bank', bank('50100099998888')).expect(409);
  await free.put('/partner/profile/tax', { pan: 'ZZZPK1234L' }).expect(409);
  expect(await db.fraudSignal.count({ where: { partnerId: free.partner.id } })).toBe(2);

  // The account was sent and checked first, and the employee joined after that.
  const b = await db.partnerBankAccount.findFirst({ where: { status: 'PENDING' }, include: { partner: true } });
  await w.fin1.post(`/staff/bank-accounts/${b.id}/check`, { nameAtBank: b.partner.name }).expect(200);
  await w.admin.post('/staff/users', { name: 'Later Person', email: 'later@teamlink.test', phone: uniquePhone(), role: 'RECRUITER', salaryAccount: '50100011112222', password: PASSWORD }).expect(201);
  await w.admin.post(`/staff/bank-accounts/${b.id}/decide`, { approve: true, note: 'Called' }).expect(409);
  await refused(sql(`UPDATE "PartnerBankAccount" SET "status" = 'VERIFIED', "usableFrom" = now() WHERE "id" = $1`, b.id), /employee/);
  await refused(sql('UPDATE "Partner" SET "panHash" = $2 WHERE "id" = $1', free.partner.id, lookupHash('pan', 'ZZZPK1234L')), /employee/);
  await refused(sql('UPDATE "Partner" SET "panHash" = $1 WHERE "panHash" IS NULL', lookupHash('pan', 'ABCPK1234L')), /23505/);
  const copy = { holder: 'x', accountEnc: 'x', accountHash: 'same', last4: '1', ifsc: 'x', status: 'VERIFIED', usableFrom: new Date(0) };
  const results = await Promise.allSettled([p, q, free].map((x) => db.partnerBankAccount.create({ data: { ...copy, partnerId: x.partner.id } })));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
});

test('10b. a partner already paid into an account that is now an employee account gets nothing more', async () => {
  const p = await partner('CR', { bank: '50100033334444' });
  const { run, payout } = await prepared(p);
  await w.admin.post('/staff/users', { name: 'New Person', email: 'new@teamlink.test', phone: uniquePhone(), role: 'RECRUITER', salaryAccount: '50100033334444', password: PASSWORD }).expect(201);
  expect((await w.admin.post(`/staff/runs/${run}/approve`).expect(409)).body.error).toMatch(/employee/);
  await w.fin1.post(`/staff/payouts/${payout.id}/remove`, { reason: 'Employee account' }).expect(200);
  expect((await w.fin1.post('/staff/runs').expect(409)).body.error).toMatch(/employee/);
});

test('11. nothing is paid to a bank account changed in the last 15 days', async () => {
  const p = await partner('CR');
  const { run } = await prepared(p);
  const account = '50100077776666';
  const oldId = (await db.partnerBankAccount.findFirst({ where: { status: 'VERIFIED' } })).id;
  await p.post('/partner/profile/bank', { holder: 'x', account, accountAgain: account, ifsc: 'HDFC0001234', password: PASSWORD }).expect(201);
  const b = await db.partnerBankAccount.findFirst({ where: { status: 'PENDING' } });
  await w.fin1.post(`/staff/bank-accounts/${b.id}/check`, { nameAtBank: p.partner.name }).expect(200);
  await refused(db.$transaction([
    db.partnerBankAccount.update({ where: { id: oldId }, data: { status: 'REPLACED' } }),
    db.partnerBankAccount.update({ where: { id: b.id }, data: { status: 'VERIFIED', verifiedById: 'x', verifiedAt: new Date(), usableFrom: new Date() } }),
  ]), /15 days/);
  await w.admin.post(`/staff/bank-accounts/${b.id}/decide`, { approve: true, note: 'Called' }).expect(200);
  await w.admin.post(`/staff/runs/${run}/approve`).expect(409); // the prepared payment named the old account
  await w.fin1.post(`/staff/payouts/${(await db.payout.findFirst()).id}/remove`, { reason: 'Account changed' }).expect(200);
  expect((await w.fin1.post('/staff/runs').expect(409)).body.error).toMatch(/new bank account/);
  await refused(sql('UPDATE "PartnerBankAccount" SET "usableFrom" = \'2026-01-01\' WHERE "id" = $1', b.id), /written once/);
  await refused(sql(`UPDATE "PartnerBankAccount" SET "accountHash" = 'x' WHERE "id" = $1`, b.id), /locked/);
  await travel('2026-07-05');
  expect(await payRun(w, '2026-07-10')).toMatchObject([{ bankAccountId: b.id }]);
});

test('11b. a bank account changed after approval stops the payment', async () => {
  const p = await partner('CR');
  const { run, payout } = await prepared(p);
  await w.admin.post(`/staff/runs/${run}/approve`).expect(200);
  await travel('2026-06-10');
  await sendToBank(w, run);
  await db.$transaction([
    db.partnerBankAccount.update({ where: { id: payout.bankAccountId }, data: { status: 'REPLACED' } }),
    db.partnerBankAccount.create({ data: { partnerId: p.partner.id, holder: 'x', accountEnc: encrypt('1'), accountHash: 'h9', last4: '9', ifsc: 'x', status: 'VERIFIED', verifiedAt: new Date(), usableFrom: addDays(new Date(), 15) } }),
  ]);
  const { id, ...body } = pay(payout.id);
  await w.fin1.post(`/staff/payouts/${id}/pay`, body).expect(409);
  await refused(markPaid(id), /conditions/);
});

test('12. the audit log cannot be changed, deleted or emptied', async () => {
  await refer(w, await partner('CR')).expect(201);
  const before = await db.auditLog.count();
  for (const command of ['UPDATE "AuditLog" SET "actorName" = \'x\'', 'DELETE FROM "AuditLog"', 'TRUNCATE "AuditLog"', 'TRUNCATE "CommissionEntry" CASCADE']) await refused(sql(command), /add-only/);
  for (const method of ['delete', 'put', 'patch']) await request(app)[method]('/api/staff/audit/1').set('x-teamlink', '1').expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
  expect(await db.auditLog.count()).toBe(before);
});

test('12b. the separate application login cannot switch the protection off', async () => {
  const commands = fs.readFileSync(new URL('../prisma/app-role.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').replaceAll('teamlink_app', 'teamlink_app_try').split(';').map((s) => s.trim()).filter(Boolean);
  const attempt = (...then) => db.$transaction([...commands, 'SET LOCAL ROLE teamlink_app_try', ...then].map((c) => db.$executeRawUnsafe(c))); // always fails, so the role is never kept
  for (const command of ['ALTER TABLE "AuditLog" DISABLE TRIGGER USER', 'DROP TRIGGER "AuditLog_add_only" ON "AuditLog"']) await refused(attempt(command), /must be owner/);
  for (const command of ['UPDATE "AuditLog" SET "detail" = \'x\'', 'DELETE FROM "AuditLog"', 'TRUNCATE "AuditLog"', 'UPDATE "CommissionEntry" SET "amount" = 1']) await refused(attempt(command), /permission denied/);
  await refused(attempt('INSERT INTO "Counter" VALUES (\'try\', 1)', 'UPDATE "Counter" SET "value" = 2', 'SELECT 1/0'), /division by zero/); // ordinary work is allowed
});

test('13. the file given to the bank is the approved file', async () => {
  const p = await partner('CR');
  const { run, payout } = await prepared(p);
  const send = (who, text) => who.post(`/staff/runs/${run}/sent`, {}, Buffer.from(text));
  await send(w.fin1, 'x').expect(409); // not approved
  await w.admin.post(`/staff/runs/${run}/approve`).expect(200);
  await travel('2026-06-10');
  const { id, ...body } = pay(payout.id);
  await w.fin1.post(`/staff/payouts/${id}/pay`, body).expect(409); // nobody showed which file was sent
  await refused(markPaid(id), /conditions/);
  const { text } = await w.fin1.get(`/staff/runs/${run}/file`).expect(200);
  await send(w.fin1, text.replace('HDFC0001234', 'HDFC0009999')).expect(409);
  expect(await db.auditLog.count({ where: { action: 'Wrong bank file' } })).toBe(1);
  await send(w.admin, text).expect(409); // approved it
  await send(w.recruiter, text).expect(403);
  await refused(sql(`UPDATE "PayoutRun" SET "sentHash" = 'other', "sentAt" = now(), "sentById" = 'x'`), /sent_file/);
  await refused(sql(`UPDATE "PayoutRun" SET "fileHash" = 'other'`), /locked/);
  expect(await codes([send(w.fin1, text), send(w.fin2, text)])).toEqual([200, 409]);
  const row = await db.payoutRun.findUnique({ where: { id: run } });
  expect(row.sentHash).toBe(row.fileHash);
  // Once it is with the bank, nothing re-opens the run.
  await refused(sql(`UPDATE "PayoutRun" SET "status" = 'PREPARED'`), /sent_file/);
  await w.fin1.post(`/staff/payouts/${id}/pay`, body).expect(200);
});

test('13b. a payment the bank returned leaves the rest of the sent run as it was approved', async () => {
  trusted();
  await readyInJune(w, await partner('CR'));
  await travel('2026-03-01');
  const other = await joined(w, await partner('CR'), { on: '2026-03-01' });
  const inv = await invoice(w, other);
  await receive(w, inv, { on: '2026-03-01' });
  await travel('2026-06-05');
  await confirmStay(w, other);
  const { body: run } = await w.fin1.post('/staff/runs').expect(201);
  await w.admin.post(`/staff/runs/${run.id}/approve`).expect(200);
  await travel('2026-06-10');
  await sendToBank(w, run.id);
  // A credit note now cannot call the money back. It comes off the next payment.
  const { body: credit } = await w.fin1.post(`/staff/invoices/${inv.id}/credits`, { amount: inv.total / 200, reason: 'Half' }).expect(201);
  await w.admin.post(`/staff/credits/${credit.id}/approve`).expect(200);
  const [one, two] = await db.payout.findMany({ orderBy: { number: 'asc' } });
  expect([one.status, two.status]).toEqual(['APPROVED', 'APPROVED']);
  await w.fin1.post(`/staff/payouts/${one.id}/remove`, { reason: 'Returned by the bank' }).expect(200);
  const { id, ...body } = pay(two.id);
  await w.fin1.post(`/staff/payouts/${id}/pay`, body).expect(200);
  expect(await db.payoutRun.findFirst()).toMatchObject({ status: 'PAID' });
});

test('14. a credit note on collected money always writes a minus line', async () => {
  const [cap, fr] = [await partner('CAP'), await partner('FR')];
  await agreement(w, { capPlan: 'STEP', capLevel: 2 });
  await share(w, fr);
  await owns(w, cap, daysAgo(200));
  const inv = await invoice(w, await joined(w, fr));
  await receive(w, inv);
  const before = sum(await entries());
  const { body } = await w.fin1.post(`/staff/invoices/${inv.id}/credits`, { amount: inv.total / 400, reason: 'A quarter' }).expect(201);
  // Approved behind the portal's back, without the minus lines.
  await refused(sql('UPDATE "CreditNote" SET "approvedAt" = now(), "approvedById" = $1', w.admin.user.id), /above (50%|the rate)/);
  expect(await codes([1, 2].map(() => w.admin.post(`/staff/credits/${body.id}/approve`)))).toEqual([200, 409]);
  const minus = await entries({ type: 'CREDIT' });
  expect(minus.map((e) => e.kind).sort()).toEqual(['CAP', 'REFERRAL']);
  expect(minus.every((e) => e.amount < 0)).toBe(true);
  expect(sum(await entries())).toBe(before * 0.75);
  await refused(sql('DELETE FROM "CreditNote"'), /add-only/);
});

test('15. anything marked as test is never paid', async () => {
  const p = await partner('CR');
  const { a, payout, run } = await prepared(p);
  const mark = (who, type, id) => who.post(`/staff/test-records/${type}/${id}`, { reason: 'Used for a trial' });
  await mark(w.fin1, 'clients', w.client.id).expect(403);
  await mark(w.admin, 'users', w.fin1.user.id).expect(404);
  await w.admin.post(`/staff/runs/${run}/approve`).expect(200);
  await mark(w.admin, 'candidates', a.candidateId).expect(200);
  expect((await db.payout.findUnique({ where: { id: payout.id } })).status).toBe('CANCELLED');
  await w.fin1.post('/staff/runs').expect(409);
  expect((await p.get('/partner/earnings')).body.entries).toMatchObject([{ state: 'WAITING', reasons: ['REVIEW'] }]);
  const [line] = await entries();
  const open = await db.payoutRun.create({ data: { number: 'RUN-X', runOn: new Date('2026-06-10'), cutoff: new Date('2026-06-05'), preparedById: 'x' } });
  await refused(db.payout.create({ data: { number: 'PAY-X', runId: open.id, partnerId: p.partner.id, bankAccountId: payout.bankAccountId, gross: line.amount, gst: 0, tds: 0, net: line.amount, lines: { create: [{ entryId: line.id, amount: line.amount }] } } }), /cannot be paid yet/);
  await refused(sql('UPDATE "Candidate" SET "isTest" = false'), /cannot be removed/);
});

test.each(['partners', 'clients'])('15b. marking %s as test stops a payment on its way', async (type) => {
  const p = await partner('CR');
  const { payout, run } = await prepared(p);
  await w.admin.post(`/staff/runs/${run}/approve`).expect(200);
  await travel('2026-06-10');
  await sendToBank(w, run);
  // The file is with the bank, and the mark is written straight into the database.
  await sql(type === 'partners' ? 'UPDATE "Partner" SET "isTest" = true' : 'UPDATE "Client" SET "isTest" = true');
  await refused(markPaid(payout.id), /conditions/);
  const { id, ...body } = pay(payout.id);
  await w.fin1.post(`/staff/payouts/${id}/pay`, body).expect(409);
  expect((await db.payout.findUnique({ where: { id } })).status).toBe('APPROVED');
});

test('16. the API holds the same rules as the screens', async () => {
  const p = await partner('CR');
  // Every staff route that writes needs a staff sign-in. A partner's cookie is not one.
  const routes = [staffRouter, controlsRouter, conductStaff].flatMap((r) => r.stack).filter((l) => l.route).flatMap((l) => Object.keys(l.route.methods).map((m) => [m, l.route.path.replace(/:\w+/g, 'x')]));
  expect(routes.length).toBeGreaterThan(40);
  for (const [method, path] of routes) {
    await request(app)[method](`/api/staff${path}`).set('x-teamlink', '1').expect(401);
    await (method === 'get' ? p.get(`/staff${path}`) : p[method](`/staff${path}`)).expect(401);
  }
  // Buttons a role does not see.
  for (const [who, paths] of [
    [w.recruiter, ['/runs', '/runs/x/approve', '/runs/x/sent', '/payouts/x/pay', '/payouts/x/remove', '/payments/x/match', '/invoices/x/payments', '/credits/x/approve', '/agreements/x/decide', '/partners/x/status', '/partners/x/pan', '/bank-accounts/x/decide', '/jobs/x/share', '/rates/x/decide', '/users', '/users/x/status', '/fraud/x/decide']],
    [w.fin1, ['/runs/x/approve', '/payments/x/match', '/credits/x/approve', '/agreements/x/decide', '/applications/x/stage', '/applications/x/join', '/applications/x/guarantee', '/partners/x/status', '/partners/x/tds', '/bank-accounts/x/decide', '/rates/x/decide', '/users']],
    [w.fraud, ['/runs', '/payouts/x/pay', '/applications/x/stage', '/clients', '/jobs', '/users', '/leads/x/accept']],
  ]) for (const path of paths) await who.post(`/staff${path}`).expect(403);
  // Fields and steps the screens do not offer.
  await refer(w, p, person({ accept: 'false' })).expect(400);
  await refer(w, p, person({ spoken: '' })).expect(400);
  await refer(w, p, person({ dob: daysAgo(17 * 365) })).expect(400);
  const forged = person({ shareBp: 5000, outcome: 'ACCEPTED', partnerId: 'x', estimate: 1 });
  await refer(w, p, forged).expect(201);
  expect(await latest()).toMatchObject({ shareBp: 2000, outcome: 'WAITING', partnerId: p.partner.id, estimate: 1_990_000 });
  await consent(w, (await latest()).id);
  const a = (await latest()).application;
  for (const to of ['INTERVIEW', 'SELECTED', 'JOINED']) await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to, checked: true, note: 'x' }).expect((r) => expect([400, 409]).toContain(r.status));
  await w.recruiter.post(`/staff/applications/${a.id}/stage`, { to: 'SCREENING' }).expect(409); // the call is not made
  const idle = await partner('CR', { status: 'SUSPENDED' });
  await refer(w, idle).expect(403);
  // Without the header only our own pages send.
  await request(app).post('/api/auth/partner/login').send({ email: p.user.email, password: PASSWORD }).expect(403);
});

test('17. a login that is switched off has no live session, even one that is signing in right then', async () => {
  const other = await staff('FINANCE');
  const live = (id) => db.session.count({ where: { userId: id, revokedAt: null } });
  const turn = (status) => w.admin.post(`/staff/users/${other.user.id}/status`, { status });
  for (let i = 0; i < 4; i += 1) {
    await Promise.all([...[1, 2, 3].map(() => browser().post('/auth/staff/login', { email: other.user.email, password: PASSWORD })), turn('DISABLED').expect(200)]);
    expect(await live(other.user.id)).toBe(0);
    await other.get('/auth/staff/me').expect(401);
    await turn('ACTIVE').expect(200);
    await other.get('/auth/staff/me').expect(401); // switching on again does not bring old sessions back
  }
  // SQL: a partner login, switched off directly.
  const p = await partner('CR');
  await sql(`UPDATE "User" SET "status" = 'DISABLED' WHERE "id" = $1`, p.user.id);
  expect(await live(p.user.id)).toBe(0);
  await p.get('/partner/home').expect(401);
  await refused(sql('UPDATE "Session" SET "revokedAt" = NULL WHERE "userId" = $1', p.user.id), /switched off/);
  await refused(db.session.create({ data: { id: 'x', userId: p.user.id, expiresAt: new Date('2030-01-01') } }), /switched off/);
});

test('18. every override keeps who asked, why, and who approved', async () => {
  const second = await staff('SUPER_ADMIN');
  const p = await partner('CR');
  await w.admin.post(`/staff/jobs/${w.job.id}/share`, { percent: 25 }).expect(400); // no reason
  await w.admin.post(`/staff/partners/${p.partner.id}/tds`, { percent: 5 }).expect(400);
  await w.admin.post(`/staff/jobs/${w.job.id}/share`, { percent: 25, reason: 'Hard to fill' }).expect(200);
  await second.post(`/staff/jobs/${w.job.id}/share`, { percent: 40, reason: 'Even harder' }).expect(409); // one at a time
  await w.admin.post(`/staff/partners/${p.partner.id}/tds`, { percent: 5, reason: 'Accountant said so' }).expect(200);
  expect((await db.requirement.findUnique({ where: { id: w.job.id } })).referralShareBp).toBe(null); // nothing changes yet
  const waiting = await db.rateChange.findMany();
  for (const o of waiting) await w.admin.post(`/staff/rates/${o.id}/decide`, { approve: true }).expect(409);
  for (const o of waiting) expect(await codes([1, 2].map(() => second.post(`/staff/rates/${o.id}/decide`, { approve: true })))).toEqual([200, 409]);
  expect((await db.requirement.findUnique({ where: { id: w.job.id } })).referralShareBp).toBe(2500);
  expect((await db.partner.findUnique({ where: { id: p.partner.id } })).tdsBp).toBe(500);
  expect(await db.rateChange.findMany({ orderBy: { key: 'asc' } })).toMatchObject([
    { key: 'JOB_SHARE', newBp: 2500, reason: 'Hard to fill', createdById: w.admin.user.id, decidedById: second.user.id, status: 'APPROVED' },
    { key: 'TDS', oldBp: 200, newBp: 500, reason: 'Accountant said so', createdById: w.admin.user.id, decidedById: second.user.id, status: 'APPROVED' },
  ]);
  expect((await second.get('/staff/rates').expect(200)).body.changes).toMatchObject([{ createdBy: w.admin.user.name, decidedBy: second.user.name }, { reason: 'Hard to fill' }]);
  await refused(sql('UPDATE "Requirement" SET "referralShareBp" = 4000'), /approved rate change/);
  await refused(sql(`UPDATE "RateChange" SET "reason" = 'x'`), /locked|add-only/);
  await refused(sql('DELETE FROM "RateChange"'), /add-only/);
  await refused(db.rateChange.create({ data: { key: 'JOB_SHARE', subjectId: 'x', label: 'x', oldBp: 2, newBp: 1, reason: ' ', createdById: 'x' } }), /complete/);
  // An unusual replacement period is the other override: a reason, and a second person.
  const terms = { signedOn: daysAgo(1), feePercent: 10, replacementDays: 120, paymentDays: 30, referralSharePercent: 20, capPlan: 'NONE' };
  await w.fin1.post(`/staff/clients/${w.client.id}/agreements`, terms, pdf).expect(400);
  await w.fin1.post(`/staff/clients/${w.client.id}/agreements`, { ...terms, exceptionReason: 'Client insisted' }, pdf).expect(201);
  await refused(sql(`UPDATE "ClientAgreement" SET "exceptionReason" = 'x' WHERE "exceptionReason" IS NOT NULL`), /written once/);
});
