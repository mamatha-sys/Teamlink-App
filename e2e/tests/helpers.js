import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'playwright/test';
import { env, serverDir, smsFile } from '../env.js';

export const DEMO_PASSWORD = 'demo-password-1';
export const pdf = { name: 'file.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% test file\n%%EOF\n') };
export const png = path.join(serverDir, '../web/public/icon.png');
export const daysAgo = (n) => new Date(Date.now() + 330 * 60_000 - n * 86_400_000).toISOString().slice(0, 10);

// Each person has their own browser and network. Sharing one would be a fraud signal.
let nets = 0;
export async function person(browser) {
  const context = await browser.newContext({ extraHTTPHeaders: { 'x-forwarded-for': `10.20.0.${(nets += 1)}` } });
  return context.newPage();
}

// The newest SMS to a phone, once it holds what we look for: a 6-digit code or a link.
export async function sms(phone, wanted) {
  let found;
  await expect.poll(() => {
    const sent = fs.existsSync(smsFile) ? fs.readFileSync(smsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
    found = sent.filter((m) => m.to.endsWith(phone)).map((m) => m.message.match(wanted)?.[0]).findLast(Boolean);
    return found;
  }).toBeTruthy();
  return found;
}
export const CODE = /\b\d{6}\b/;

const email = (page) => page.getByLabel(/email/i);
const signInButton = (page) => page.getByRole('button', { name: /sign in/i });

export async function signIn(page, area, login, password = DEMO_PASSWORD) {
  await page.goto(`/${area}`);
  await email(page).fill(login);
  await page.getByLabel(/password/i).fill(password);
  await signInButton(page).click();
}

export async function staff(browser, login) {
  const page = await person(browser);
  await signIn(page, 'staff', login);
  const code = page.getByLabel(/code/i);
  await expect(code).toBeVisible();
  await code.fill(execFileSync('node', ['scripts/demo-code.js', login], { cwd: serverDir, env: { ...process.env, ...env }, encoding: 'utf8' }).trim());
  await page.getByRole('button', { name: /continue/i }).click();
  await expect(menu(page)).toBeVisible();
  return page;
}

export const menu = (page) => page.getByRole('navigation');
export const open = (page, item) => menu(page).getByRole('link', { name: item }).click();
export const tab = (page, name) => page.getByRole('tab', { name }).click();
export const row = (page, text) => page.getByRole('row').filter({ hasText: text });

// The dialog on top. A form opened from a dialog is a dialog inside it.
export const dialog = (page) => page.getByRole('dialog').last();
export const close = (page) => dialog(page).getByRole('button', { name: /close/i }).click();

// Fills the form in the top dialog and sends it. Keys are labels; true ticks a box, an object is a file.
export async function submit(page, fields, button) {
  const box = dialog(page);
  for (const [label, value] of fields) {
    const field = box.getByLabel(label);
    if (value === true) await field.check();
    else if (typeof value === 'object' || await field.getAttribute('type') === 'file') await field.setInputFiles(value);
    else if (await field.evaluate((el) => el.tagName === 'SELECT')) await field.selectOption({ label: value });
    else await field.fill(value);
  }
  const before = await page.getByRole('dialog').count();
  await box.getByRole('button', { name: button }).click();
  await expect(page.getByRole('dialog')).toHaveCount(before - 1);
}
