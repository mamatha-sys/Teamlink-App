import { expect, test } from 'playwright/test';
import { menu, open, person, signIn, staff } from './helpers.js';

const links = (page) => menu(page).getByRole('link');
const more = (page) => menu(page).getByRole('button', { name: 'More' });

test('everyday pages are in the menu and every other page is under More', async ({ browser }) => {
  // Not the founder: a sign-in code works once, and the journey test uses the founder's.
  const page = await staff(browser, 'finance2@demo.test');
  const main = ['Dashboard', 'Partners', 'Finance', 'Money checks', 'Reports'];
  await expect(links(page)).toHaveText(main);
  await more(page).click();
  await expect(links(page)).toHaveText([...main, 'Candidates', 'Jobs', 'Disputes', 'My account']);

  // More stays open while one of its pages is on screen, and closes again after.
  await open(page, 'Disputes');
  await expect(page.getByRole('heading', { name: 'Disputes' })).toBeVisible();
  await expect(links(page)).toHaveCount(9);
  await open(page, 'Finance');
  await expect(links(page)).toHaveCount(5);
});

test('on a phone the main pages are at the bottom, with the whole menu one tap away', async ({ browser }) => {
  const page = await person(browser);
  await page.setViewportSize({ width: 360, height: 740 });
  await signIn(page, 'partner', 'fr@demo.test');
  await expect(links(page)).toHaveText(['Home', 'Jobs', 'My candidates', 'Earnings']);
  await menu(page).getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name: 'Profile' }).click();
  await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Menu' })).toHaveCount(0); // choosing a page closes it
});
