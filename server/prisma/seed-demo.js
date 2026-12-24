// Fills an EMPTY local database with invented people and companies, so the screens
// can be looked at. It goes through the same services as the real app, moving the
// clock back so that months of work are already there.
const Real = Date;
let shift = 0;
globalThis.Date = class extends Real {
  constructor(...args) { if (args.length) super(...args); else super(Real.now() + shift); }
  static now() { return Real.now() + shift; }
};
const clock = (date) => { shift = date ? date.getTime() + 6 * 3_600_000 - Real.now() : 0; };

const { config, policy } = await import('../src/config.js');
const { change, db, nextCode } = await import('../src/db.js');
const { encrypt, lookupHash, referralCode } = await import('../src/lib/crypto.js');
const { addDays, dayOfMonth, today, ymd } = await import('../src/lib/dates.js');
const { PHOTO, PROOF, RESUME, SIGNED, storeFile } = await import('../src/lib/files.js');
const { companyKey, emailKey, phoneKey } = await import('../src/lib/normalize.js');
const { newSecret } = await import('../src/lib/totp.js');
const { hashPassword } = await import('../src/routes/auth.js');
const { acceptLead, createLead, decideAgreement, progressLead, proposeAgreement, recordFollowUp } = await import('../src/services/clients.js');
const { recordKyc } = await import('../src/services/client-groups.js');
const { bankProblem } = await import('../src/services/fraud.js');
const { approvedFile, approveRun, matchPayment, payPayout, prepareRun, raiseInvoice, recordLeaving, recordPayment } = await import('../src/services/money.js');
const { confirmSent } = await import('../src/services/controls.js');
const { recordCheck } = await import('../src/services/checks.js');
const { scoreWork, sendForm } = await import('../src/services/screening.js');
const { answerConsent, confirmGuarantee, moveStage, newConsentLink, recordCall, recordJoining, submitCandidate } = await import('../src/services/referrals.js');

if (config.production) throw new Error('Demo data is never loaded in production.');
if (await db.user.count()) throw new Error('This database already has data. Use an empty one.');

const PASSWORD = 'demo-password-1';
const passwordHash = await hashPassword(PASSWORD);
const start = today();
const ago = (n) => addDays(start, -n);
const file = (kind, bytes = '%PDF-1.4\n% demo file\n%%EOF\n') => storeFile({ buffer: Buffer.from(bytes, 'latin1'), originalname: 'demo', size: bytes.length }, kind);

const staff = {};
for (const [key, name, role] of [['founder', 'Asha Rao', 'SUPER_ADMIN'], ['recruiter', 'Kiran Joshi', 'RECRUITER'], ['finance1', 'Meera Shah', 'FINANCE'], ['finance2', 'Dev Nair', 'FINANCE'], ['fraud', 'Tara Bose', 'FRAUD_REVIEWER']]) {
  staff[key] = await db.user.create({ data: { name, email: `${key}@demo.test`, role, passwordHash, mfaSecretEnc: encrypt(newSecret()), mfaEnabledAt: new Date(), bankHash: key === 'recruiter' ? lookupHash('bank', '30000000001') : null } });
}
const as = (key) => ({ user: staff[key], ip: '10.0.0.1' });

let n = 0;
async function addPartner(login, name, role, city, status = 'ACTIVE') {
  n += 1;
  const active = status === 'ACTIVE';
  const phone = `98480${String(10_000 + n * 137)}`;
  const email = `${login}@demo.test`;
  const pan = `ABCP${'ABCDEFGH'[n]}${1000 + n}K`;
  const account = String(20_000_000_000 + n * 7_777);
  const photo = await db.storedFile.create({ data: await file(PHOTO, '\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01') });
  const p = await change(async (tx) => tx.partner.create({
    data: {
      code: await nextCode(tx, 'partner', 'PTR', 4), role, name, dob: new Date('1988-04-12'), phone, phoneKey: phoneKey(phone), email, emailKey: emailKey(email), city, status, panEnc: encrypt(pan), panHash: lookupHash('pan', pan), panLast4: pan.slice(-4), tdsBp: policy.defaultTdsBp, photoId: photo.id,
      referralCode: referralCode(), termsVersion: policy.partnerTermsVersion, termsAt: new Date(), declaredAt: new Date(), ...(active ? { panCheckedAt: new Date(), verifiedAt: ago(260), verifiedById: staff.founder.id } : {}),
      bankAccounts: { create: { holder: name, accountEnc: encrypt(account), accountHash: lookupHash('bank', account), last4: account.slice(-4), ifsc: 'HDFC0001234', ...(active ? { status: 'VERIFIED', nameAtBank: name.toUpperCase(), checkedById: staff.finance1.id, verifiedById: staff.founder.id, verifiedAt: new Date(), usableFrom: new Date(0) } : {}) } },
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

// ---- clients and agreements ----
const lead = (companyName, contactName, city, pan, relationship) => {
  n += 1;
  return change((tx) => createLead(tx, cap.ctx, cap, { companyName, contactName, city, pan, relationship, domain: `${companyName.split(' ')[0].toLowerCase()}.example`, phone: `97000${10_000 + n * 211}` }));
};
async function agree(client, terms) {
  const signed = await file(SIGNED);
  return change((tx) => proposeAgreement(tx, as('recruiter'), client.id, { signedOn: today(), paymentDays: 30, referralShareBp: 2000, capPlan: 'NONE', capLevel: 1, capFlatBp: null, capDisclosure: false, ...terms }, signed));
}
const approve = (a) => change((tx) => decideAgreement(tx, as('founder'), a.id, true));
const direct = (name, city, pan) => change(async (tx) => tx.client.create({ data: { code: await nextCode(tx, 'client', 'CLI', 4), name, nameKey: companyKey(name), city, pan, lastContactOn: today() } }));

clock(ago(250));
const l1 = await lead('Sunrise Foods Pvt Ltd', 'Meena Iyer', 'Hyderabad', 'AABCS1234F', 'Worked together for six years');
const sunrise = await change((tx) => acceptLead(tx, as('founder'), l1.id, { note: 'Not found in TeamLink' }));
await change((tx) => recordKyc(tx, as('recruiter'), sunrise.id, { gstin: '36AABCS1234F1Z5', cin: 'U15400TG2015PTC100001', directors: ['01234567', '07654321'], registeredOn: new Date('2015-06-10'), note: 'Visited the Hyderabad office' }));
await approve(await agree(sunrise, { feeBp: 833, replacementDays: 90, capPlan: 'STEP', capDisclosure: true, capSignatory: 'Suresh Iyer, Managing Director' }));
const orbit = await direct('Orbit Technologies Pvt Ltd', 'Bengaluru', 'AABCO5678T');
await approve(await agree(orbit, { feeBp: 1000, replacementDays: 60 }));

async function job(client, title, location, experience, from, to, openToAll, partners) {
  return change(async (tx) => tx.requirement.create({
    data: { code: await nextCode(tx, 'job', 'JOB', 4), clientId: client.id, title, location, experience, ctcFrom: from * 10_000_000, ctcTo: to * 10_000_000, openToAll, openings: 3, createdById: staff.recruiter.id, description: `${title} based in ${location}. Five working days a week.`, shares: { create: partners.map((p) => ({ partnerId: p.id })) } },
  }));
}
const sales = await job(sunrise, 'Area Sales Manager', 'Hyderabad', '5 to 8 years', 8, 12, true, [fr, fr2]);
const dev = await job(orbit, 'Backend Developer', 'Bengaluru', '3 to 6 years', 14, 22, false, [fr, fr2]);
const store = await job(sunrise, 'Store Supervisor', 'Vijayawada', '1 to 3 years', 3, 4, true, [fr]);

// ---- candidates ----
let c = 0;
const send = async (partner, toJob, name) => {
  c += 1;
  const phone = `9${String(100_000_000 + c * 37_913_377).slice(-9)}`;
  const resume = await file(RESUME);
  const data = { name, dob: new Date(`199${c % 10}-0${1 + (c % 9)}-1${c % 10}`), phone, email: `${name.toLowerCase().replace(/ /g, '.')}@example.com`, city: toJob.location, experience: '4 years', accept: true };
  return (await change((tx) => submitCandidate(tx, partner.ctx, partner, toJob.id, data, resume))).submission;
};
const answer = async (s, yes = true) => {
  const link = await change((tx) => newConsentLink(tx, as('recruiter'), s.id));
  await change((tx) => answerConsent(tx, { actorName: 'Candidate', ip: `10.9.0.${c}` }, link.url.split('/').pop(), yes));
  return db.application.findFirst({ where: { submission: { id: s.id } } });
};
async function refer(partner, toJob, name, until) {
  const a = await answer(await send(partner, toJob, name));
  if (until === 'NEW') return a;
  const claim = await db.ownershipClaim.findFirst({ where: { subjectId: a.candidateId, status: 'PENDING' } });
  await change((tx) => recordCall(tx, as('recruiter'), claim.id, { result: 'CONFIRMED', note: 'Knows the partner, nobody asked for money' }));
  for (const to of ['SCREENING', 'INTERVIEW', 'SELECTED']) {
    for (const [kind, how, note] of { INTERVIEW: [['PHOTO_ID', 'VIDEO_CALL', 'Aadhaar seen on video call'], ['COUNCIL', null, 'Not a nurse or doctor']], SELECTED: [['EXPERIENCE', 'UAN', 'Service history matches the resume'], ['DEGREE', 'DIGILOCKER', 'Degree matches the resume']] }[to] ?? []) {
      await change((tx) => recordCheck(tx, as('recruiter'), a.id, { kind, how, note, result: how ? 'PASSED' : 'NOT_NEEDED' }));
    }
    await change((tx) => moveStage(tx, as('recruiter'), a.id, to, { note: { SCREENING: 'Good fit' }[to] }));
    if (to === until) return a;
  }
  return a;
}
async function joined(partner, toJob, name, days, ctcLakh, tier = 'SOURCING') {
  clock(ago(days));
  const a = await refer(partner, toJob, name, 'SELECTED');
  const full = tier === 'FULL_CYCLE';
  if (full) {
    await change((tx) => sendForm(tx, partner.ctx, partner, a.id, {
      spokeOn: today(), work: 'Five years building payment services in Node and PostgreSQL for a lending company.', skills: 'I asked about database locking and code reviews, and we went through one of his own projects.',
      reason: 'His present team is moving to Pune and he wants to stay in Bengaluru.', concerns: 'His company may offer more money, so I call him every week.', expectedCtc: ctcLakh * 10_000_000, noticeDays: 60,
    }));
  }
  if (partner.role === 'FR') {
    const points = full ? 2 : 0;
    await change((tx) => scoreWork(tx, as('recruiter'), a.id, { scores: { SCREENING: points, DOCUMENTS: points, INTERVIEW: points, OFFER: points, JOINING: points }, reason: full ? 'Handled everything, and the candidate confirmed it' : 'Sent the resume, and TeamLink did the rest' }));
  }
  const proof = await file(PROOF);
  await change((tx) => recordJoining(tx, as('recruiter'), a.id, { joiningDate: today(), offeredCtc: ctcLakh * 10_000_000 }, proof));
  return a;
}
async function bill(a, { part = 1, match = true, after = 20 } = {}) {
  const inv = await change((tx) => raiseInvoice(tx, as('finance1'), a.id, { invoiceDate: today() }));
  if (!part) return inv;
  clock(addDays(today(), after));
  const amount = Math.round(inv.total * part);
  const tds = Math.round(amount / 11.8); // 10% of the fee, kept by the client
  const p = await change((tx) => recordPayment(tx, as('finance1'), inv.id, { received: amount - tds, tds, receivedOn: today(), reference: `DEMO-UTR-${inv.number}` }));
  if (match) await change((tx) => matchPayment(tx, as('founder'), p.id));
  return inv;
}
const stays = async (a) => {
  const { guaranteeEnd } = await db.application.findUnique({ where: { id: a.id } });
  clock(guaranteeEnd);
  await change((tx) => confirmGuarantee(tx, as('recruiter'), a.id, { note: 'HR confirmed by email' }));
};

for (const [p, j, name, days, ctc, tier] of [[fr, dev, 'Arjun Mehta', 230, 18, 'FULL_CYCLE'], [cr, sales, 'Suresh Babu', 225, 9], [fr, sales, 'Priya Nambiar', 160, 10], [cr, store, 'Anitha Kumari', 155, 3.6]]) {
  const a = await joined(p, j, name, days, ctc, tier);
  await bill(a);
  await stays(a);
}
const month = (back) => dayOfMonth(start, 5, -back);
clock(month(2));
const { run } = await change((tx) => prepareRun(tx, as('finance1')));
await change((tx) => approveRun(tx, as('founder'), run.id));
clock(addDays(month(2), 5));
await change(async (tx) => confirmSent(tx, as('finance1'), run.id, Buffer.from((await approvedFile(tx, run.id)).file)));
for (const p of await db.payout.findMany({ where: { runId: run.id } })) await change((tx) => payPayout(tx, as('finance1'), p.id, { paidOn: today(), reference: `DEMO-NEFT-${p.number}` }));

await bill(await joined(cr, sales, 'Divya Menon', 92, 8.5)); // the client must now confirm
const left = await joined(fr2, dev, 'Karan Malhotra', 60, 15);
await bill(left, { part: 0 });
clock(ago(20));
await change((tx) => recordLeaving(tx, as('recruiter'), left.id, { leftOn: today(), note: 'Took another offer' }));
await bill(await joined(fr, dev, 'Neha Kulkarni', 45, 16), { part: 0.5 });
const late = await bill(await joined(cr, sales, 'Harish Reddy', 40, 11), { part: 0 });
clock(ago(9));
await change((tx) => recordFollowUp(tx, cap.ctx, cap, late.id, { how: 'CALL', outcome: 'Spoke to Ravi in accounts, payment is planned for Friday' }));
await bill(await joined(fr, sales, 'Vikram Chauhan', 25, 9.5), { match: false });
await joined(fr2, sales, 'Ishita Roy', 6, 11);

clock(start.getUTCDate() >= policy.cutoffDay ? month(0) : month(1));
await change((tx) => prepareRun(tx, as('finance1')));

// ---- today ----
clock(ago(3));
const l2 = await lead('Harbour Hospitals Limited', 'Dr. Sana Mirza', 'Visakhapatnam', 'AABCH4321H', 'Family doctor for years');
const harbour = await change((tx) => acceptLead(tx, as('founder'), l2.id, { note: 'Last contact more than two years ago' }));
await change((tx) => progressLead(tx, as('recruiter'), l2.id, { meetingOn: today() }));
await agree(harbour, { feeBp: 833, replacementDays: 90, capPlan: 'FLAT', capFlatBp: 2000, capDisclosure: true, capSignatory: 'Dr. Omar Mirza, Director' });
await lead('Greenleaf Logistics LLP', 'Vikas Gupta', 'Nagpur', 'AAGFG8765L', 'Former colleague');
await refer(fr, dev, 'Manoj Pillai', 'SELECTED');
await refer(fr, sales, 'Deepa Krishnan', 'INTERVIEW');
await refer(cr, store, 'Ramesh Yadav', 'INTERVIEW');
await refer(fr2, dev, 'Aditi Ghosh', 'SCREENING');
await refer(cr, sales, 'Swathi Rao', 'SCREENING');
await refer(cr, store, 'Venkat Rao', 'NEW');
clock();
await send(fr, store, 'Pooja Bhatt');
await send(cr, store, 'Gopal Naidu');
await answer(await send(fr2, dev, 'Nitin Deshmukh'), false);
// A partner tries to use an employee's salary account. It is refused, and staff see it.
await change((tx) => bankProblem(tx, fr2.ctx, fr2, { accountHash: lookupHash('bank', '30000000001'), last4: '0001' }));

console.log(`Demo data loaded on ${ymd(today())}. Every demo login uses the password "${PASSWORD}":`);
console.log('  Partners: cap@demo.test, fr@demo.test, fr2@demo.test, cr@demo.test, new@demo.test');
console.log('  Staff:    founder, recruiter, finance1, finance2, fraud (each @demo.test)');
console.log('Staff need a sign-in code. Get one with: npm run demo:code -- founder@demo.test');
await db.$disconnect();
