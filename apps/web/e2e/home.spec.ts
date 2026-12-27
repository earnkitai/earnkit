import { test, expect } from '@playwright/test';
import { seed } from './helpers/seed';

test.beforeAll(async () => {
  await seed(false);
});

test('the hero says you set your price, with one Continue with X and no lookup', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('You set your price.');
  await expect(page.locator('.hsub')).toHaveText('Founders book you for posts on X, at your price.');
  const cta = page.locator('.hhero').getByRole('link', { name: 'Continue with X' });
  await expect(cta).toHaveCount(1);
  await expect(cta).toHaveAttribute('href', '/x/start?next=/claim');
  await expect(page.locator('.hclose').getByRole('link', { name: 'Continue with X' })).toHaveAttribute('href', '/x/start?next=/claim');
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/worth/i);
});

test('the lookup API is gone', async ({ request }) => {
  expect((await request.get('/api/worth?handle=maya_builds')).status()).toBe(404);
});

test('at 390x844 the title fits in 2 lines and the button is full width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const lines = await page.locator('h1').evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
  expect(lines).toBeLessThanOrEqual(2);
  const btn = await page.locator('.hhero').getByRole('link', { name: 'Continue with X' }).boundingBox();
  expect(btn!.width).toBeGreaterThan(330);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('the page has exactly one h1', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1')).toHaveCount(1);
});

test('a failed sign-in says so on the home page', async ({ page }) => {
  await page.goto('/?signin=failed');
  await expect(page.locator('.hfail')).toHaveText("Sign-in didn't work. Try again.");
  await page.goto('/');
  await expect(page.getByText("Sign-in didn't work")).toHaveCount(0);
});
