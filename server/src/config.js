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
// Optional separate address for staff. Cookies are kept apart by host name, not by port.
const staffUrl = (env.STAFF_URL || '').replace(/\/+$/, '') || null;
if (staffUrl && production && !staffUrl.startsWith('https://')) throw new Error('STAFF_URL must be an https:// address in production.');
if (staffUrl && new URL(staffUrl).hostname === new URL(appUrl).hostname) throw new Error('STAFF_URL must use a different host name from APP_URL.');

if (env.SMTP_HOST && !/@[^\s>]+/.test(env.MAIL_FROM || '')) throw new Error('MAIL_FROM must be an email address when SMTP_HOST is set.');

const lookup = [env.NAME_LOOKUP_URL, env.NAME_LOOKUP_CLIENT_ID, env.NAME_LOOKUP_CLIENT_SECRET];
if (lookup.some(Boolean) && !lookup.every(Boolean)) throw new Error('Set all of NAME_LOOKUP_URL, NAME_LOOKUP_CLIENT_ID and NAME_LOOKUP_CLIENT_SECRET, or none.');
if (production && lookup[0] && !lookup[0].startsWith('https://')) throw new Error('NAME_LOOKUP_URL must be an https:// address in production.');

const sms = {
  url: env.SMS_URL || null,
  authHeader: env.SMS_AUTH_HEADER || '',
  body: JSON.parse(env.SMS_BODY || '{"to":"{to}","message":"{text}","template_id":"{template}"}'),
  form: env.SMS_FORMAT === 'form',
  templates: { CODE: env.SMS_TEMPLATE_CODE || '', LINK: env.SMS_TEMPLATE_LINK || '' },
  dailyLimit: Number(env.SMS_DAILY_LIMIT || 500),
  timeoutMs: 8000,
  log: env.NODE_ENV === 'development', // without a provider, print messages in the server log
};
if (production && sms.url && !sms.url.startsWith('https://')) throw new Error('SMS_URL must be an https:// address in production.');
if (!(sms.dailyLimit > 0)) throw new Error('SMS_DAILY_LIMIT must be a number above 0.');

export const config = {
  sms,
  production,
  appUrl,
  staffUrl,
  dataKey,
  port: Number(env.PORT || 4100),
  storageDir: env.STORAGE_DIR || './storage',
  // Virus scanner (ClamAV). Without a host, uploads are not scanned.
  clamd: { host: env.CLAMD_HOST || null, port: Number(env.CLAMD_PORT || 3310), timeoutMs: 20_000 },
  trustProxy: Number(env.TRUST_PROXY || 0),
  rateLimits: env.NODE_ENV !== 'test',
  // PAN and bank name lookup. null: Finance types the names.
  nameLookup: lookup[0] ? { url: lookup[0].replace(/\/+$/, ''), clientId: lookup[1], clientSecret: lookup[2], timeoutMs: (Number(env.NAME_LOOKUP_TIMEOUT) || 20) * 1000 } : null,
  // First digits of internet (VoIP) phone numbers, for a risk signal. Empty = not checked.
  voipPrefixes: (env.VOIP_PREFIXES || '').split(',').map((p) => p.trim()).filter(Boolean),
  // Shown on the public pages. Anything left empty is not shown.
  company: {
    name: env.COMPANY_NAME || 'TeamLink Consultants', address: env.COMPANY_ADDRESS || null, cin: env.COMPANY_CIN || null, phone: env.COMPANY_PHONE || null, email: env.COMPANY_EMAIL || null,
    website: env.COMPANY_WEBSITE || null, grievanceOfficer: env.GRIEVANCE_OFFICER || null,
  },
  // Without SMTP_HOST no email goes out, and messages are seen only in the portal.
  mail: env.SMTP_HOST ? { host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), user: env.SMTP_USER || null, password: env.SMTP_PASSWORD || '', from: env.MAIL_FROM } : null,
};

// Optional amounts in rupees. Unset means no limit.
function rupeeLimit(name) {
  if (!env[name]) return null;
  const n = Number(env[name]);
  if (!(n > 0)) throw new Error(`${name} must be an amount in rupees, like 50000.`);
  return Math.round(n * 100);
}

// The numbers from "TeamLink Referral Portal V2" (sections 9 to 11). Shares, days and
// fees that apply to a submission are copied onto it, so a change here affects new ones only.
const LAKH = 100_000 * 100; // paise
export const policy = {
  partnerTermsVersion: '2026-12-v4',
  consentNoticeVersion: '2026-12-v4',

  // Candidates (R-14 to R-17)
  consentHours: 72,
  callHours: 48,
  callAgainHours: 24, // for the next recruiter, when the first was late or left
  ownershipDays: 180,
  idleDays: 30,
  internalContactDays: 180,
  submissionsPerJob: 5,
  openPerPartner: 25,
  submissionsPerDay: 30,
  detailViewsPerDay: 30, // R-34
  consentLinksPerCandidate: 2, // in 30 days
  crPaidPerQuarter: 10,

  // Clients (R-06 to R-13, R-39, R-40)
  openLeads: 5,
  openLeadsAfterFirstPaid: 10,
  leadDecisionDays: 5, // working days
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
  scheduleMonths: 36,
  tailMonths: 12,
  nomineeMonths: 6,
  latePaymentDays: 90,
  noticeDays: 30,
  followUpDays: [0, 7, 15, 30],

  // Shares of the fee actually collected (R-18, R-19, R-27, R-41, R-45)
  referralShareBp: 2000,
  frSourcingBp: 2000,
  frFullCycleBp: 3500,
  fullCycleScore: 8, // out of 10, given by the TeamLink recruiter for each joining
  copiedOverBp: 8000, // a screening form more alike than this is a copy (FR-21)
  corporateBp: 4000,
  slabs: [{ upTo: 5, addBp: 0 }, { upTo: 15, addBp: 500 }, { upTo: Infinity, addBp: 1000 }],
  slabDays: 90,
  poolCapBp: 5000,
  shareAlertBp: 4500, // the Super Admin is told
  replacementDays: { min: 30, max: 90 },
  rewardOnceDays: 365,
  forwardBp: 2500, // R-21: also a share of the fee collected, like every rate (R-23)
  forwardDays: 90, // from the client's shortlisting to the joining with another client
  positionReviewDays: 183, // R-26: six months between two joinings on one position

  // Paying partners (R-25, R-29, R-30, R-32)
  payoutDay: 10,
  cutoffDay: 5,
  bankHoldDays: 15,
  trustHoldDays: { NEW: 30, VERIFIED: 15, TRUSTED: 0 },
  // Section 10.3. The owner has not chosen the amounts yet, so there is no monthly limit until they are set.
  monthlyLimit: { NEW: rupeeLimit('MONTHLY_LIMIT_NEW'), VERIFIED: rupeeLimit('MONTHLY_LIMIT_VERIFIED'), TRUSTED: rupeeLimit('MONTHLY_LIMIT_TRUSTED') },
  auditSample: { NEW: { percent: 100, min: 0 }, VERIFIED: { percent: 25, min: 1 }, TRUSTED: { percent: 10, min: 5 } },
  auditBeforeApproval: env.AUDIT_BEFORE_APPROVAL === '1',
  receiptMatchDays: 3, // working days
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
  // The daily risk scan. It looks at the last scoreDays days, and "min" is the fewest cases worth judging.
  scan: {
    hour: 6, // India time
    selection: { min: 10, minOthers: 20, minOtherPartners: 3, gap: 0.3 }, // 30 points above everyone else
    lateLeavers: { days: 30, min: 3, share: 0.3 },
    sameHandler: { min: 8, minOthers: 8, share: 0.9, othersShare: 0.6 },
    edges: { days: 3, min: 3, share: 0.5 },
    firstPayout: { newDays: 180, amount: 1 * LAKH }, // the first payment comes about 4 months after a joining
    workHours: { from: 9, to: 19, closedDays: [0], min: 3 }, // 0 is Sunday
  },
  burst: { referrals: 6, minutes: 10 },
  numberRun: { people: 3, within: 10 }, // three people whose numbers are this close
  resumeLikeness: 0.6,

  // Personal details (sections 9.2 and 12). Only taxYears is from the document; a lawyer must confirm the rest.
  privacy: {
    requestDays: 30, // to answer someone asking about their own details
    unansweredDays: 365, // referrals the candidate never agreed to
    resumeDays: 365, // after the last activity
    candidateDays: 730, // after the last activity
    taxYears: 8, // financial years
    requestKeepDays: 365, // contact details on a closed request
    sessionKeepDays: 365, // sign-in records, and the emails and SMS that were sent
  },

  noticeReplyDays: 7,
  disputeWindowDays: 30,

  // Conduct (R-04, R-36, R-37, section 10.4)
  disputeAnswerDays: 7,
  appealWorkingDays: 15,
  reportAnswerDays: 7,
  declarationDays: 365,
  suspensionDays: 90,
  rateNoticeDays: 60,
  frRateNoticeDays: 30,

  // Signing in
  maxFailedLogins: 5,
  lockMinutes: 30,
  tempPasswordDays: 3,
  staffIdleMinutes: 60,
  partnerIdleMinutes: 30,
  sessionHours: 12,

  // Codes by SMS (section 9.1, R-17). The counts are for 24 hours.
  sms: { codeMinutes: 10, codeTries: 5, gapSeconds: 60, codesPerPhone: 5, openPerIp: 30, openPerDevice: 10, consentPerPartner: 30 },
};
