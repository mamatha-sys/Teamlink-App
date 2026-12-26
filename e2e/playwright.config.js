import { defineConfig } from 'playwright/test';
import { url } from './env.js';

export default defineConfig({
  testDir: './tests', workers: 1, forbidOnly: !!process.env.CI, reporter: 'list', timeout: 180_000,
  expect: { timeout: 10_000 },
  use: { baseURL: url, actionTimeout: 15_000 },
  webServer: { command: 'node start.mjs', url: `${url}/api/health`, timeout: 180_000, reuseExistingServer: false, stdout: 'pipe' },
});
