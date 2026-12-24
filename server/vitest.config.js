import { defineConfig } from 'vitest/config';

// Tests wipe their database, so they only ever run on one whose name ends in _test.
const url = process.env.TEST_DATABASE_URL || 'postgresql://teamlink:teamlink@localhost:5432/teamlink_referral_test';
if (!new URL(url).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL must name a database ending in _test.');

export default defineConfig({
  test: {
    globalSetup: './test/setup.js', fileParallelism: false, testTimeout: 20_000,
    env: { NODE_ENV: 'test', DATABASE_URL: url, DATA_KEY: Buffer.alloc(32, 7).toString('base64'), STORAGE_DIR: '/tmp/teamlink-referral-test-files', APP_URL: 'http://localhost:5190', TRUST_PROXY: '1' },
  },
});
