import { expect, test } from 'playwright/test';
import { DEMO_PASSWORD, menu, person, signIn } from './helpers.js';

test('a partner cannot open staff pages', async ({ browser }) => {
  const page = await person(browser);
  await signIn(page, 'partner', 'cr@demo.test');
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole('link', { name: /finance|audit|fraud/i })).toHaveCount(0);

  for (const path of ['', '/applications', '/clients', '/partners', '/finance', '/fraud', '/audit', '/users']) {
    await page.goto(`/staff${path}`);
    await expect(page.getByRole('heading', { name: /staff sign in/i })).toBeVisible();
    await expect(menu(page)).toHaveCount(0);
  }

  // The screens only hide things. The server must refuse too.
  for (const path of ['dashboard', 'applications', 'clients', 'partners', 'finance', 'fraud', 'audit', 'users', 'reports/payouts']) {
    const res = await page.request.get(`/api/staff/${path}`);
    expect(res.status(), path).toBe(401);
  }
  const prepare = await page.request.post('/api/staff/runs', { headers: { 'x-teamlink': '1' }, data: {} });
  expect(prepare.status()).toBe(401);

  // Nor does a partner's password work on the staff side.
  await signIn(page, 'staff', 'cr@demo.test', DEMO_PASSWORD);
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(menu(page)).toHaveCount(0);

  // The partner is still signed in on their own side.
  await page.goto('/partner');
  await expect(menu(page)).toBeVisible();
});
