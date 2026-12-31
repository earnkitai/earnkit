import { test, expect, type Page } from '@playwright/test';
import { seed } from './helpers/seed';

test.beforeAll(async () => {
  await seed(false);
});

const link = (page: Page, name: string) => page.locator('main').getByRole('link', { name, exact: true });

test('the home page is for founders: what they get, how, and one way to creators', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText(['Get your launch seen on X.']);
  await expect(page.locator('.wsay p')).toHaveText("Pay creators to post about what you've built.");
  await expect(link(page, 'Find creators')).toHaveCount(2);
  await expect(link(page, 'Find creators').first()).toHaveAttribute('href', '/creators');
  await expect(page.getByRole('heading', { level: 3 })).toHaveText(['Pick a creator', 'They say yes', 'It goes live']);
  await expect(page.locator('.wk')).toHaveCount(0);
  await expect(page.locator('nav .links a')).toHaveText(['Find creators', 'For creators', 'Docs']);
  await expect(page.locator('nav').getByRole('link', { name: 'Sign in with X' })).toHaveAttribute('href', '/x/start?next=/home');
  await link(page, 'Get paid for it').click();
  await expect(page).toHaveURL(/\/creators\/join$/);
});

test('the page for creators: what they get, how, and one way in', async ({ page }) => {
  await page.goto('/creators/join');
  await expect(page.locator('h1')).toHaveText(['Get paid to post on X.']);
  await expect(link(page, 'Continue with X')).toHaveCount(2);
  await expect(link(page, 'Continue with X').first()).toHaveAttribute('href', '/x/start?next=/claim');
  await expect(page.getByRole('heading', { level: 3 })).toHaveText(['Choose what you offer', 'Say yes to the ones you like', 'Get paid a day later']);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/creators\/join\/opengraph-image/);
  expect((await page.request.get('/creators/join/opengraph-image')).headers()['content-type']).toBe('image/png');
});

test('the lookup API is gone', async ({ request }) => {
  expect((await request.get('/api/worth?handle=maya_builds')).status()).toBe(404);
});

test('on a phone both fit, and the menu has every link', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ['/', '/creators/join']) {
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
    await expect(page.locator('main a').first()).toBeInViewport();
    await page.getByRole('button', { name: 'Menu' }).click();
    await expect(page.locator('.menusheet a')).toHaveText(['Find creators', 'For creators', 'Docs', 'Sign in with X']);
  }
});

test('a failed sign-in says so on the home page', async ({ page }) => {
  await page.goto('/?signin=failed');
  await expect(page.locator('main').getByRole('alert')).toHaveText("Sign-in didn't work. Try again.");
  await page.goto('/');
  await expect(page.getByText("Sign-in didn't work")).toHaveCount(0);
});
