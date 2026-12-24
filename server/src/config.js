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
};

// Business rules that are still proposals until the V2 requirements are confirmed.
export const policy = {
  ownershipDays: 365,
  consentLinkDays: 7,
  consentNoticeVersion: '2026-12',
  partnerTermsVersion: '2026-12',
  bankWaitHours: 72,
  gstPercentBp: 1800,
  defaultTdsBp: 1000,
  maxSubmissionsPerDay: 25,
  earlyLeavesBeforeAlert: 2,
  maxFailedLogins: 5,
  lockMinutes: 30,
  staffIdleMinutes: 60,
  partnerIdleMinutes: 30,
  sessionHours: 12,
};
