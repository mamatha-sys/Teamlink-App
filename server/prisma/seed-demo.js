// Fills an EMPTY local database with invented people and companies, so the screens
// can be looked at. It goes through the same services as the real app.
import { config } from '../src/config.js';
import { change, db, nextCode } from '../src/db.js';
import { encrypt, lookupHash, referralCode } from '../src/lib/crypto.js';
import { addDays, today, ymd } from '../src/lib/dates.js';
import { PROOF, RESUME, storeFile } from '../src/lib/files.js';
import { companyKey, emailKey, phoneKey } from '../src/lib/normalize.js';
import { hashPassword } from '../src/routes/auth.js';
import { checkBankAccount } from '../src/services/fraud.js';
import { approvePayout, payPayout, preparePayout, raiseInvoice, recordLeaving, recordPayment } from '../src/services/money.js';
import { acceptLead, answerConsent, decideClaim, moveStage, newConsentLink, recordJoining, submitCandidate } from '../src/services/referrals.js';
import { newSecret } from '../src/lib/totp.js';

if (config.production) throw new Error('Demo data is never loaded in production.');
if (await db.user.count()) throw new Error('This database already has data. Use an empty one.');

const PASSWORD = 'demo-password-1';
const passwordHash = await hashPassword(PASSWORD);
const ago = (n) => addDays(today(), -n);
const pdf = (kind) => storeFile({ buffer: Buffer.from('%PDF-1.4\n% demo file\n'), originalname: 'demo.pdf', size: 21 }, kind);

const staff = {};
for (const [key, name, role] of [['founder', 'Asha Rao', 'SUPER_ADMIN'], ['recruiter', 'Kiran Joshi', 'RECRUITER'], ['finance1', 'Meera Shah', 'FINANCE'], ['finance2', 'Dev Nair', 'FINANCE'], ['fraud', 'Tara Bose', 'FRAUD_REVIEWER']]) {
  const secret = newSecret();
  staff[key] = await db.user.create({ data: { name, email: `${key}@demo.test`, role, passwordHash, ...(role === 'RECRUITER' ? {} : { mfaSecretEnc: encrypt(secret), mfaEnabledAt: new Date() }), bankHash: key === 'recruiter' ? lookupHash('bank', '30000000001') : null } });
}
const as = (key) => ({ user: staff[key], ip: '10.0.0.1' });

let n = 0;
async function addPartner(login, name, role, city, status = 'ACTIVE') {
  n += 1;
  const phone = `98480${String(10_000 + n * 137)}`;
  const email = `${login}@demo.test`;
  const pan = `ABCP${'ABCDEFGH'[n]}${1000 + n}K`;
  const account = String(20_000_000_000 + n * 7_777);
  const p = await change(async (tx) => tx.partner.create({
    data: {
      code: await nextCode(tx, 'partner', 'PTR', 4), role, name, phone, phoneKey: phoneKey(phone), email, emailKey: emailKey(email), city, status, panEnc: encrypt(pan), panHash: lookupHash('pan', pan), panLast4: pan.slice(-4), tdsBp: 1000,
      referralCode: referralCode(), termsVersion: '2026-12', termsAt: new Date(), ...(status === 'ACTIVE' ? { verifiedAt: new Date(), verifiedById: staff.founder.id } : {}),
      bankAccounts: { create: { holder: name, accountEnc: encrypt(account), accountHash: lookupHash('bank', account), last4: account.slice(-4), ifsc: 'HDFC0001234', ...(status === 'ACTIVE' ? { status: 'VERIFIED', verifiedAt: new Date(), usableFrom: new Date(0) } : {}) } },
    },
  }));
  const user = await db.user.create({ data: { name, email, role, passwordHash, phoneKey: phoneKey(phone), partnerId: p.id } });
  return { ...p, ctx: { user, ip: `10.0.1.${n}` } };
}
const cap = await addPartner('cap', 'Farhan Ali', 'CAP', 'Hyderabad');
const fr = await addPartner('fr', 'Nisha Verma', 'FR', 'Pune');
const fr2 = await addPartner('fr2', 'Rohit Sen', 'FR', 'Kolkata');
const cr = await addPartner('cr', 'Lakshmi Devi', 'CR', 'Vijayawada');
await addPartner('new', 'Imran Khan', 'FR', 'Chennai', 'PENDING');

// Sample rates only. The real ones come from TeamLink.
const rule = { status: 'APPROVED', version: 1, guaranteeDays: 90, effectiveFrom: new Date('2026-01-01'), createdById: staff.finance1.id, decidedById: staff.finance2.id, decidedAt: new Date() };
await db.commissionRule.createMany({ data: [
  { role: 'FR', basis: 'PERCENT_FEE', percentBp: 3000, ...rule }, { role: 'CAP', basis: 'PERCENT_FEE', percentBp: 1000, ...rule }, { role: 'CR', basis: 'FIXED', fixedAmount: 500_000, ...rule },
] });

async function lead(company, contact, city) {
  n += 1;
  const phone = `97000${10_000 + n * 211}`;
  return change(async (tx) => tx.clientLead.create({ data: { code: await nextCode(tx, 'lead', 'LEAD', 4), partnerId: cap.id, companyName: company, nameKey: companyKey(company), contactName: contact, phone, phoneKey: phoneKey(phone), city } }));
}
const l1 = await lead('Sunrise Foods Pvt Ltd', 'Meena Iyer', 'Hyderabad');
const sunrise = await change((tx) => acceptLead(tx, as('recruiter'), l1.id, { note: 'Not found in TeamLink' }));
await lead('Greenleaf Logistics LLP', 'Vikas Gupta', 'Nagpur');
await lead('Orbit Technologies Limited', 'Sana Mirza', 'Bengaluru');
const orbit = await change(async (tx) => tx.client.create({ data: { code: await nextCode(tx, 'client', 'CLI', 4), name: 'Orbit Technologies Pvt Ltd', nameKey: companyKey('Orbit Technologies'), city: 'Bengaluru' } }));

async function job(client, title, location, experience, salaryText, openToAll, partners) {
  return change(async (tx) => tx.requirement.create({
    data: { code: await nextCode(tx, 'job', 'JOB', 4), clientId: client.id, title, location, experience, salaryText, openToAll, openings: 3, createdById: staff.recruiter.id, description: `Role: ${title.toLowerCase()}, based in ${location}. Five working days a week.`, shares: { create: partners.map((p) => ({ partnerId: p.id })) } },
  }));
}
const sales = await job(sunrise, 'Area Sales Manager', 'Hyderabad', '5 to 8 years', '₹8 to 12 lakh', true, [fr, fr2]);
const dev = await job(orbit, 'Backend Developer', 'Bengaluru', '3 to 6 years', '₹14 to 22 lakh', false, [fr, fr2]);
const store = await job(sunrise, 'Store Supervisor', 'Vijayawada', '1 to 3 years', '₹3 to 4 lakh', true, [fr]);

let c = 0;
async function refer(partner, toJob, name, until, { joined, ctc = 1_000_000, agree = true } = {}) {
  c += 1;
  const phone = `9${String(100_000_000 + c * 37_913_377).slice(-9)}`;
  const data = { name, phone, email: `${name.toLowerCase().replace(/ /g, '.')}@example.com`, city: 'Hyderabad', experience: '4 years' };
  const resume = await pdf(RESUME);
  const { application: a } = await change((tx) => submitCandidate(tx, partner.ctx, partner, toJob.id, data, resume));
  if (until === 'NEW') return a;
  const claim = await db.ownershipClaim.findFirst({ where: { subjectId: a.candidateId, status: 'PENDING' } });
  await change((tx) => decideClaim(tx, as('recruiter'), claim.id, { isNew: true }));
  const link = await change((tx) => newConsentLink(tx, as('recruiter'), a.id));
  await change((tx) => answerConsent(tx, { actorName: 'Candidate', ip: `10.9.0.${c}` }, link.url.split('/').pop(), agree));
  for (const to of agree ? ['SCREENING', 'INTERVIEW', 'SELECTED'] : []) {
    await change((tx) => moveStage(tx, as('recruiter'), a.id, to));
    if (to === until) return a;
  }
  if (!agree) return a;
  const proof = await pdf(PROOF);
  await change((tx) => recordJoining(tx, as('recruiter'), a.id, { joiningDate: ago(joined), offeredCtc: ctc * 100 }, proof));
  return a;
}
async function bill(a, joined, fee, paid) {
  const inv = await change((tx) => raiseInvoice(tx, as('finance1'), a.id, { fee: fee * 100, invoiceDate: ago(joined - 1) }));
  if (paid) await change((tx) => recordPayment(tx, as('finance1'), inv.id, { amount: Math.round(inv.total * paid), receivedOn: ago(2), reference: `DEMO-UTR-${inv.number}` }));
}

const a1 = await refer(fr, dev, 'Arjun Mehta', 'JOINED', { joined: 130, ctc: 1_800_000 });
await bill(a1, 130, 150_000, 1);
const first = await change((tx) => preparePayout(tx, as('finance1'), fr.id));
await change((tx) => approvePayout(tx, as('finance2'), first.id));
await change((tx) => payPayout(tx, as('founder'), first.id, { paidOn: today(), reference: 'DEMO-UTR-PAY-1' }));
await bill(await refer(fr, sales, 'Priya Nambiar', 'JOINED', { joined: 100 }), 100, 83_300, 1);
await bill(await refer(cr, store, 'Suresh Babu', 'JOINED', { joined: 96, ctc: 360_000 }), 96, 30_000, 1);
await change((tx) => preparePayout(tx, as('finance1'), cr.id));
await bill(await refer(fr, dev, 'Neha Kulkarni', 'JOINED', { joined: 45, ctc: 1_600_000 }), 45, 133_000, 0.5);
const left = await refer(fr2, dev, 'Karan Malhotra', 'JOINED', { joined: 60, ctc: 1_500_000 });
await bill(left, 60, 125_000, 0);
await change((tx) => recordLeaving(tx, as('recruiter'), left.id, { leftOn: ago(20), note: 'Took another offer' }));
await refer(fr2, sales, 'Ishita Roy', 'JOINED', { joined: 6, ctc: 1_100_000 });
await refer(fr, dev, 'Manoj Pillai', 'SELECTED');
await refer(fr, sales, 'Deepa Krishnan', 'INTERVIEW');
await refer(cr, store, 'Ramesh Yadav', 'INTERVIEW');
await refer(fr2, dev, 'Aditi Ghosh', 'SCREENING');
await refer(cr, sales, 'Harish Reddy', 'SCREENING');
await refer(fr2, dev, 'Nitin Deshmukh', '', { agree: false });
await refer(fr, store, 'Pooja Bhatt', 'NEW');
await refer(cr, store, 'Venkat Rao', 'NEW');

// A partner enters an employee's salary account: the fraud screen shows it.
await change(async (tx) => {
  const row = await tx.partnerBankAccount.create({ data: { partnerId: fr2.id, holder: 'R Sen', accountEnc: encrypt('30000000001'), accountHash: lookupHash('bank', '30000000001'), last4: '0001', ifsc: 'ICIC0000001' } });
  await checkBankAccount(tx, fr2.ctx, fr2, row);
});

console.log(`Demo data loaded on ${ymd(today())}. Every demo login uses the password "${PASSWORD}":`);
console.log('  Partners: cap@demo.test, fr@demo.test, fr2@demo.test, cr@demo.test, new@demo.test');
console.log('  Staff:    founder, recruiter, finance1, finance2, fraud (each @demo.test)');
console.log('All staff except the recruiter need a sign-in code. Get one with: npm run demo:code -- founder@demo.test');
await db.$disconnect();
