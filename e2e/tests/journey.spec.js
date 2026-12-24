import fs from 'node:fs';
import { expect, test } from 'playwright/test';
import { close, CODE, daysAgo, dialog, open, pdf, person, png, row, sms, staff, submit, tab } from './helpers.js';

const PARTNER = 'Sudha Menon';
const CANDIDATE = 'Rahul Deshpande';
const PASSWORD = 'a long password 7';
// 12,00,000 a year at a fee of 8.33% is 99,960, and 1,17,952.80 with GST.
// The referrer earns 20% of the fee, and 2% TDS comes off.
const COMMISSION = '₹19,992';
const PAID = '₹19,592.16';

test('from registering a partner to paying them', async ({ browser }) => {
  const partner = await person(browser);
  const founder = await staff(browser, 'founder@demo.test');
  const recruiter = await staff(browser, 'recruiter@demo.test');
  const finance = await staff(browser, 'finance1@demo.test');

  await test.step('partner registers and adds their details', async () => {
    await partner.goto('/register');
    await partner.getByRole('radio', { name: /candidate referrer/i }).check();
    await partner.getByLabel(/full name/i).fill(PARTNER);
    await partner.getByLabel(/date of birth/i).fill('1990-02-03');
    await partner.getByLabel(/mobile/i).fill('9812345670');
    await partner.getByLabel(/email/i).fill('sudha.menon@example.com');
    await partner.getByLabel(/password/i).fill(PASSWORD);
    await partner.getByRole('checkbox', { name: /not work for teamlink/i }).check();
    await partner.getByRole('checkbox', { name: /partner rules/i }).check();
    await partner.getByRole('button', { name: /create account/i }).click();
    await partner.getByLabel(/code from the sms/i).fill(await sms('9812345670', CODE));
    await partner.getByRole('button', { name: /create account/i }).click();

    await open(partner, /profile/i);
    await partner.getByRole('button', { name: /add photo/i }).click();
    await submit(partner, [[/photo/i, png]], /send/i);
    await partner.getByRole('button', { name: /add pan/i }).click();
    await submit(partner, [[/^PAN/, 'AKLPM4321Q']], /save/i);
    await partner.getByRole('button', { name: /add bank/i }).click();
    await submit(partner, [[/holder/i, PARTNER], [/^account number$/i, '50100123456789'], [/number again/i, '50100123456789'], [/ifsc/i, 'HDFC0004321'], [/password/i, PASSWORD]], /submit/i);
  });

  await test.step('staff verify the partner', async () => {
    await open(finance, /partners/i);
    await finance.getByRole('button', { name: PARTNER }).click();
    const names = finance.getByRole('button', { name: /check the name/i }); // the PAN, then the bank account
    await names.first().click();
    await submit(finance, [[/name on the pan/i, PARTNER]], /save/i);
    await expect(names).toHaveCount(1);
    await names.click();
    await submit(finance, [[/name at the bank/i, PARTNER]], /save/i);
    await close(finance);

    await open(founder, /partners/i);
    await founder.getByRole('button', { name: PARTNER }).click();
    await dialog(founder).getByRole('button', { name: /^approve$/i }).click();
    await submit(founder, [[/phone/i, 'She read out the last four digits']], /approve/i);
    await dialog(founder).getByRole('button', { name: /approve partner/i }).click();
    await expect(dialog(founder).getByRole('button', { name: /suspend/i })).toBeVisible();
    await close(founder);
  });

  await test.step('partner refers a candidate', async () => {
    await open(partner, /jobs/i);
    await partner.reload();
    const job = partner.getByRole('article').filter({ has: partner.getByRole('heading', { name: 'Area Sales Manager' }) });
    await expect(job).toContainText('₹');
    await job.getByRole('button', { name: /refer/i }).click();
    await submit(partner, [[/full name/i, CANDIDATE], [/date of birth/i, '1994-06-07'], [/mobile/i, '8765432109'], [/email/i, 'rahul.deshpande@example.com'], [/resume/i, pdf], [/i spoke to/i, true], [/i accept/i, true]], /send/i);
    await open(partner, /my candidates/i);
    await expect(row(partner, CANDIDATE)).toBeVisible();
  });

  await test.step('staff send the consent link', async () => {
    await open(recruiter, /candidates/i);
    await tab(recruiter, /waiting/i);
    await row(recruiter, CANDIDATE).getByRole('button', { name: /link/i }).click();
    await expect(dialog(recruiter)).toContainText(/sent by sms/i);
    await close(recruiter);
  });

  await test.step('candidate agrees with a code on their own phone', async () => {
    const candidate = await person(browser);
    await candidate.goto(await sms('8765432109', /http\S+\/consent\/[\w-]+/));
    await expect(candidate.getByText(new RegExp(PARTNER))).toBeVisible();
    await candidate.getByRole('button', { name: /i agree/i }).click();
    await candidate.getByLabel(/code/i).fill(await sms('8765432109', CODE));
    await candidate.getByRole('button', { name: /i agree/i }).click();
    await expect(candidate.getByText(/you agreed/i)).toBeVisible();
  });

  await test.step('recruiter calls, moves the candidate on and records the joining', async () => {
    await recruiter.reload();
    await tab(recruiter, /in progress/i);
    await recruiter.getByRole('button', { name: CANDIDATE }).click();
    const move = (to) => dialog(recruiter).getByRole('button', { name: to });
    await expect(move(/record joining|move to/i)).toHaveCount(0); // nothing moves before the call
    await move(/^knows the partner/i).click();
    await submit(recruiter, [[/candidate say/i, 'Knows her from work, nobody asked for money']], /save/i);
    await move(/move to screening/i).click();
    await move(/move to interview/i).click();
    await expect(recruiter.getByText(/check.*first|first.*check/i).first()).toBeVisible(); // nor before the checks
    const waiting = dialog(recruiter).getByRole('button', { name: 'Record', exact: true });
    let left = 4;
    for (const [label, result, how] of [['Photo ID', 'Passed', 'On a video call'], ['Council registration', 'Not needed'], ['Experience', 'Passed', 'UAN service history'], ['Degree', 'Passed', 'DigiLocker']]) {
      await expect(waiting).toHaveCount(left); // the screen has the last answer
      left -= 1;
      await waiting.first().click();
      await expect(dialog(recruiter).getByRole('heading', { name: label })).toBeVisible();
      await dialog(recruiter).getByLabel('Result').selectOption({ label: result });
      await submit(recruiter, [...(how ? [[/how did you check/i, how]] : []), [/what did you see/i, 'A sales job, and all papers match']], /save/i);
    }
    await move(/move to interview/i).click();
    await move(/move to selected/i).click();
    await move(/record joining/i).click();
    await submit(recruiter, [[/joining date/i, daysAgo(200)], [/ctc/i, '1200000'], [/proof/i, pdf]], /save/i);
  });

  await test.step('finance invoices the client and records the payment', async () => {
    await open(finance, /finance/i);
    await tab(finance, /invoices/i);
    await row(finance, CANDIDATE).getByRole('button', { name: /invoice/i }).click();
    await submit(finance, [[/invoice date/i, daysAgo(199)]], /invoice/i);
    await expect(row(finance, CANDIDATE)).toContainText('₹1,17,952.80');
    await row(finance, CANDIDATE).getByRole('button', { name: /record payment/i }).click();
    await submit(finance, [[/received in the bank/i, '107956.80'], [/tds/i, '9996'], [/date received/i, daysAgo(180)], [/reference/i, 'E2E-UTR-1']], /save/i);
    // Finance recorded it, so Finance cannot match it.
    await expect(row(finance, CANDIDATE).getByRole('button', { name: /statement/i })).toHaveCount(0);
  });

  await test.step('another person matches the payment with the bank statement', async () => {
    await open(founder, /finance/i);
    await tab(founder, /invoices/i);
    const match = row(founder, CANDIDATE).getByRole('button', { name: /statement/i });
    await match.click();
    await expect(match).toHaveCount(0);
    await tab(founder, /commission/i);
    await expect(row(founder, CANDIDATE).filter({ hasText: PARTNER })).toContainText(COMMISSION);
  });

  await test.step('the client confirms the person is still there', async () => {
    await dialog(recruiter).getByRole('button', { name: /still employed/i }).click();
    await submit(recruiter, [[/who at the client/i, 'HR confirmed by email']], /confirm/i);
    await expect(dialog(recruiter).getByRole('button', { name: /still employed/i })).toHaveCount(0);
  });

  const approve = founder.getByRole('button', { name: /^approve ₹/i });
  const approveRun = async () => { // the monthly check is not done in the demo data, so the portal asks once more
    await approve.click();
    await dialog(founder).getByRole('button', { name: /approve anyway/i }).click();
    await expect(approve).toHaveCount(0);
  };
  await test.step('the payment run is prepared by one person and approved by another', async () => {
    // The demo data already has a run waiting, and only one can wait at a time.
    await tab(founder, /partner payments/i);
    await approveRun();

    await finance.reload();
    await finance.getByRole('button', { name: /prepare/i }).click();
    await expect(row(finance, CANDIDATE).filter({ hasText: PARTNER })).toContainText(PAID);
    await expect(finance.getByRole('button', { name: /^approve/i })).toHaveCount(0);

    await founder.reload();
    await approveRun();
  });

  await test.step('finance pays with the approved file only', async () => {
    await finance.reload();
    const run = finance.locator('section').filter({ hasText: CANDIDATE }).filter({ hasText: /bank file/i }).last();
    const download = finance.waitForEvent('download');
    await run.getByRole('link', { name: /bank file/i }).click();
    const file = await (await download).path();
    await run.getByRole('button', { name: /confirm the file/i }).click();
    await dialog(finance).getByLabel(/file given/i).setInputFiles({ name: 'bank.csv', mimeType: 'text/csv', buffer: Buffer.from('changed') });
    await dialog(finance).getByRole('button', { name: /confirm/i }).click();
    await expect(dialog(finance)).toContainText(/not the approved file/i);
    await submit(finance, [[/file given/i, { name: 'bank.csv', mimeType: 'text/csv', buffer: fs.readFileSync(file) }]], /confirm/i);
  });

  const payment = () => row(partner, PAID);
  await test.step('partner sees the money', async () => {
    await open(partner, /earnings/i);
    await expect(row(partner, CANDIDATE)).toContainText(COMMISSION);
    await expect(payment()).toContainText(/processed/i);

    await finance.reload();
    await row(finance, CANDIDATE).filter({ hasText: PARTNER }).getByRole('button', { name: /paid/i }).click();
    await submit(finance, [[/payment date/i, daysAgo(0)], [/reference/i, 'E2E-NEFT-1']], /paid/i);

    await partner.reload();
    await expect(payment()).toContainText('E2E-NEFT-1');
    await expect(payment()).toContainText('Paid');
  });
});
