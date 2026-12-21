import { test, expect, type Page } from '@playwright/test';
import { seed } from './helpers/seed';

// Nobody is on EarnKit yet, so fixture handles come back as 'other'.
test.beforeAll(async () => {
  await seed(false);
});

async function lookUp(page: Page, value: string) {
  const hero = page.locator('#hero');
  await hero.getByRole('textbox', { name: 'X handle' }).fill(value);
  await hero.getByRole('button', { name: 'See my worth' }).click();
  return hero.locator('.result');
}

test('maya_builds shows a range and Claim it with', async ({ page }) => {
  await page.goto('/');
  const result = await lookUp(page, 'maya_builds');
  await expect(result).toContainText('$160–200');
  await expect(result).toContainText('a post · not on EarnKit yet');
  await expect(result.getByRole('link', { name: /Claim it with/ })).toHaveAttribute('href', '/x/start?next=/claim');
  const invite = result.getByRole('link', { name: 'Invite them' });
  const href = await invite.getAttribute('href');
  expect(href).toMatch(/^https:\/\/x\.com\/intent\/post\?text=/);
  const text = new URL(href!).searchParams.get('text');
  expect(text).toMatch(/^@maya_builds your posts are worth about \$160 to \$200 on EarnKit\. Claim it: https?:\/\/[^ ]+\/claim$/);
});

test('a pasted profile URL works', async ({ page }) => {
  await page.goto('/');
  const result = await lookUp(page, 'https://x.com/devtom');
  await expect(result).toContainText('a post · not on EarnKit yet');
  await expect(result).toContainText('Invite them');
  await expect(page.locator('#hero').getByRole('textbox', { name: 'X handle' })).toHaveValue('devtom');
});

test('few_posts shows the too few posts copy', async ({ page }) => {
  await page.goto('/');
  const result = await lookUp(page, 'few_posts');
  await expect(result).toHaveText('Not enough recent posts to price yet.');
});

test('the closing box shows its result under itself', async ({ page }) => {
  await page.goto('/');
  const closing = page.locator('#closing');
  await closing.getByRole('textbox', { name: 'X handle' }).fill('locked_acct');
  await closing.getByRole('textbox', { name: 'X handle' }).press('Enter');
  await expect(closing.locator('.result')).toHaveText('This account is private.');
  await expect(page.locator('#hero .result')).toHaveCount(0);
});

test('at 390x844 the title fits in 2 lines and the box and button stack', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const h1 = page.locator('h1');
  const lines = await h1.evaluate((el) => {
    const lh = parseFloat(getComputedStyle(el).lineHeight);
    return Math.round(el.getBoundingClientRect().height / lh);
  });
  expect(lines).toBeLessThanOrEqual(2);
  const box = await page.locator('#hero .hfield').boundingBox();
  const btn = await page.locator('#hero').getByRole('button', { name: 'See my worth' }).boundingBox();
  expect(btn!.y).toBeGreaterThanOrEqual(box!.y + box!.height);
  expect(Math.abs(btn!.width - box!.width)).toBeLessThan(2);
  const scrollW = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollW).toBeLessThanOrEqual(390);
});

test('the page has exactly one h1', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('h1')).toHaveCount(1);
});

test('api/worth answers JSON with no-store', async ({ request }) => {
  const res = await request.get('/api/worth?handle=nobody_here_xyz');
  expect(res.status()).toBe(200);
  expect(res.headers()['cache-control']).toContain('no-store');
  expect(await res.json()).toEqual({ kind: 'not_found' });
});

test('a server error shows the generic copy; only 429 shows busy', async ({ page }) => {
  await page.goto('/');
  await page.route('**/api/worth**', (r) => r.fulfill({ status: 500, body: 'x' }));
  let result = await lookUp(page, 'devtom');
  await expect(result).toHaveText('Something went wrong. Try again.');
  await page.unroute('**/api/worth**');
  await page.route('**/api/worth**', (r) =>
    r.fulfill({ status: 429, contentType: 'application/json', body: '{"kind":"busy"}' }),
  );
  result = await lookUp(page, 'devtom');
  await expect(result).toContainText('Lots of lookups today.');
});

test('button is disabled in flight and an edited input is kept', async ({ page }) => {
  await page.goto('/');
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/api/worth**', async (r) => {
    await gate;
    await r.continue();
  });
  const hero = page.locator('#hero');
  const input = hero.getByRole('textbox', { name: 'X handle' });
  await input.fill('https://x.com/devtom');
  await hero.getByRole('button', { name: 'See my worth' }).click();
  await expect(hero.getByRole('button', { name: 'See my worth' })).toBeDisabled();
  await input.fill('ana_ships');
  release();
  await expect(hero.locator('.result')).toContainText('not on EarnKit yet');
  await expect(input).toHaveValue('ana_ships');
  await expect(hero.getByRole('button', { name: 'See my worth' })).toBeEnabled();
});

test('the two search forms have distinct names', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('search', { name: 'Look up your worth', exact: true })).toHaveCount(1);
  await expect(page.getByRole('search', { name: 'Look up your worth again' })).toHaveCount(1);
});

test('a failed sign-in says so on the home page', async ({ page }) => {
  await page.goto('/?signin=failed');
  await expect(page.locator('.hfail')).toHaveText("Sign-in didn't work. Try again.");
  await page.goto('/');
  await expect(page.getByText("Sign-in didn't work")).toHaveCount(0);
});
