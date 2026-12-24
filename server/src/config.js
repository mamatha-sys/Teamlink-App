const env = process.env;

function required(name) {
  if (!env[name]) throw new Error(`${name} is not set. See .env.example.`);
  return env[name];
}

const dataKey = Buffer.from(required('DATA_KEY'), 'base64');
if (dataKey.length !== 32) throw new Error('DATA_KEY must be 32 bytes in base64: openssl rand -base64 32');

const production = env.NODE_ENV === 'production';
const appUrl = (env.APP_URL || 'http://localhost:5190').replace(/\/+$/, '');
if (production && !appUrl.startsWith('https://')) throw new Error('APP_URL must be an https:// address in production.');

export const config = {
  production,
  appUrl,
  dataKey,
  port: Number(env.PORT || 4100),
  storageDir: env.STORAGE_DIR || './storage',
  trustProxy: Number(env.TRUST_PROXY || 0),
  rateLimits: env.NODE_ENV !== 'test',
  // Shown on the public pages. Anything left empty is not shown.
  company: {
    name: env.COMPANY_NAME || 'TeamLink Consultants', address: env.COMPANY_ADDRESS || null, cin: env.COMPANY_CIN || null, phone: env.COMPANY_PHONE || null, email: env.COMPANY_EMAIL || null,
    website: env.COMPANY_WEBSITE || null, grievanceOfficer: env.GRIEVANCE_OFFICER || null,
  },
};

// The numbers from "TeamLink Referral Portal V2" (sections 9 to 11). Shares, days and
// fees that apply to a submission are copied onto it, so a change here affects new ones only.
const LAKH = 100_000 * 100; // paise
export const policy = {
  partnerTermsVersion: '2026-12-v2',
  consentNoticeVersion: '2026-12-v2',

  // Candidates (R-14 to R-17)
  consentHours: 72,
  callHours: 48,
  ownershipDays: 180,
  idleDays: 30,
  internalContactDays: 180,
  submissionsPerJob: 5,
  openPerPartner: 25,
  submissionsPerDay: 30,
  consentLinksPerCandidate: 2, // in 30 days
  crPaidPerQuarter: 10,

  // Clients (R-06 to R-13, R-39, R-40)
  openLeads: 5,
  openLeadsAfterFirstPaid: 10,
  leadProtectionDays: 90,
  leadMeetingDays: 21,
  leadExtensionDays: 30,
  leadCooldownDays: 180,
  clientContactDays: 730,
  clientIdleDays: 365,
  capRates: { 1: [1000, 500, 250], 2: [1500, 1000, 500], 3: [2500, 1500, 750] },
  capReactivationBp: 500,
  capReactivationDays: 365,
  capL1YearLimit: 3 * LAKH, // per client
  minFeeBp: 833,
  latePaymentDays: 90,
  noticeDays: 30,
  followUpDays: [0, 7, 15, 30],

  // Shares of the fee actually collected (R-18, R-19, R-27, R-41, R-45)
  referralShareBp: 2000,
  frSourcingBp: 2000,
  frFullCycleBp: 3500,
  corporateBp: 4000,
  slabs: [{ upTo: 5, addBp: 0 }, { upTo: 15, addBp: 500 }, { upTo: Infinity, addBp: 1000 }],
  slabDays: 90,
  poolCapBp: 5000,
  replacementDays: { min: 30, max: 90 },
  rewardOnceDays: 365,

  // Paying partners (R-25, R-29, R-30, R-32)
  payoutDay: 10,
  cutoffDay: 5,
  bankHoldDays: 15,
  trustHoldDays: { NEW: 30, VERIFIED: 15, TRUSTED: 0 },
  riskHoldBp: 2000,
  riskHoldDays: 180,
  gstPercentBp: 1800,
  defaultTdsBp: 200, // commission; an accountant must confirm the category

  // Risk score (section 10.2)
  amberScore: 20,
  redScore: 50,
  strongSignal: 35,
  scoreDays: 180,
  earlyLeavesBeforeAlert: 2,

  noticeReplyDays: 7,
  disputeWindowDays: 30,

  // Signing in
  maxFailedLogins: 5,
  lockMinutes: 30,
  staffIdleMinutes: 60,
  partnerIdleMinutes: 30,
  sessionHours: 12,
};
