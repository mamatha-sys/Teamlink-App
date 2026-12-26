// Settings shared by the test server and the tests. Everything here is throwaway.
const os = require('node:os');
const path = require('node:path');

// The database is emptied on every run, so its name must end in _test.
const DATABASE_URL = process.env.E2E_DATABASE_URL || 'postgresql://teamlink:teamlink@localhost:5432/teamlink_referral_e2e_test';
if (!new URL(DATABASE_URL).pathname.endsWith('_test')) throw new Error('E2E_DATABASE_URL must name a database ending in _test.');

const PORT = process.env.E2E_PORT || '4190';
const url = `http://localhost:${PORT}`;
const SMS_PORT = Number(PORT) + 1; // start.mjs listens here in place of an SMS company
const STORAGE_DIR = path.join(os.tmpdir(), `teamlink-e2e-files-${PORT}`);

module.exports = {
  url, SMS_PORT, smsFile: `${STORAGE_DIR}-sms.jsonl`,
  serverDir: path.join(__dirname, '../server'),
  env: {
    DATABASE_URL, PORT, NODE_ENV: 'development', APP_URL: url, TRUST_PROXY: '1',
    DATA_KEY: Buffer.alloc(32, 7).toString('base64'), STORAGE_DIR, SMS_URL: `http://localhost:${SMS_PORT}/`,
  },
};
