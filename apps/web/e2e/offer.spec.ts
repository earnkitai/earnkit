import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { seed } from './helpers/seed';
import { db, signIn } from './helpers/booking';

const SHOTS = join(__dirname, '../../../shots');
const SIZES = [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]] as const;
const LINE = "@new_voice isn't on EarnKit yet. Make an offer anyway.";

test.describe.configure({ mode: 'serial' });

test.beforeEach(async () => {
  await seed(true);
});

async function find(page: Page, handle: string) {
  await page.getByRole('searchbox', { name: 'Search creators or type an @handle' }).fill(handle);
  await page.getByRole('button', { name: `Make an offer to @${handle.replace(/^@/, '')}` }).click();
}

for (const [name, size] of SIZES) {
  test(`the /creators box takes a founder to /@handle (${name})`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/creators');
    await expect(page.getByRole('heading', { name: 'Who do you want posting about you?' })).toBeVisible();
    // A screenshot hides the caret with a style on every input: before the page is hydrated, React reports that as a mismatch.
    await expect(page.getByRole('searchbox')).toHaveAttribute('data-ready', '1');
    await page.screenshot({ path: join(SHOTS, `v73-task3-creators-${name}.png`) });
    await find(page, 'new_voice');
    await expect(page).toHaveURL('/@new_voice');
    await expect(page.getByText(LINE)).toBeVisible();
    await page.screenshot({ path: join(SHOTS, `v73-task3-unclaimed-${name}.png`) });
  });
}

test('typing a live creator puts their card first with no offer row, Enter does nothing without a row', async ({ page }) => {
  await page.goto('/creators');
  const search = page.getByRole('searchbox', { name: 'Search creators or type an @handle' });
  await expect(search).toHaveAttribute('data-ready', '1');
  for (const text of ['@Maya_Builds', 'https://x.com/maya_builds?s=20']) {
    const settled = page.waitForResponse((r) => r.url().toLowerCase().includes('/api/creators?q=maya_builds'));
    await search.fill(text);
    await settled;
    await expect(page.getByRole('button', { name: /Make an offer to/ })).toHaveCount(0);
    await expect(page.locator('.fcard').first()).toContainText('@maya_builds');
  }
  await search.fill('dev tools');
  await search.press('Enter');
  await expect(page).toHaveURL('/creators');
  await expect(page.getByRole('button', { name: /Make an offer to/ })).toHaveCount(0);
});

test('a pasted x.com link shows the row for that handle', async ({ page }) => {
  await page.goto('/creators');
  await page.getByRole('searchbox', { name: 'Search creators or type an @handle' }).fill('https://x.com/new_voice?s=20');
  await expect(page.getByRole('button', { name: 'Make an offer to @new_voice' })).toBeVisible();
});

test('the box words a private or unknown account and stays on /creators', async ({ page }) => {
  await page.goto('/creators');
  await find(page, 'locked_acct');
  await expect(page.locator('.foffer-err[role=alert]')).toHaveText("@locked_acct's account is private. Offers go to public accounts.");
  await expect(page).toHaveURL('/creators');
  await find(page, 'nobody_here');
  await expect(page.getByText("There's no X account called @nobody_here.")).toBeVisible();
  await expect(page).toHaveURL('/creators');
});

test('signed out on /@new_voice: Continue with X, no form, noindex and the offer title', async ({ page }) => {
  const res = await page.goto('/@new_voice');
  expect(res?.status()).toBe(200);
  await expect(page).toHaveTitle(/^Make an offer to @new_voice on EarnKit/);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  await expect(page.getByRole('heading', { level: 1, name: 'New Voice' })).toBeVisible();
  await expect(page.getByText(LINE)).toBeVisible();
  const cx = page.getByRole('link', { name: 'Continue with X' });
  await expect(cx).toHaveAttribute('href', `/x/start?next=${encodeURIComponent('/@new_voice?book=post')}`);
  await expect(page.getByRole('button', { name: 'Send request' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Claim it with' })).toBeVisible();
  await expect(page.getByText('Invite them')).toHaveCount(0);
  expect(await page.content()).not.toContain('\u2014');
});

for (const [name, size] of SIZES) {
  test(`devtom makes a $150 offer to @new_voice (${name})`, async ({ page }) => {
    await page.setViewportSize(size);
    await signIn(page, 'devtom', '/@new_voice?book=post');
    const offer = page.getByRole('spinbutton', { name: 'Your offer' });
    await expect(offer).toHaveValue('');
    const tabs = page.getByRole('tablist', { name: 'Format' });
    await expect(tabs.getByRole('tab')).toHaveText(['Post', 'Video', 'Quote post']);
    await expect(page.getByText('Podcast')).toHaveCount(0);
    await expect(page.getByText("I don't do")).toHaveCount(0);
    await expect(page.getByText(/You pay \$/)).toHaveCount(0);
    await offer.fill('150');
    await expect(page.getByText('You pay $150 only if @new_voice says yes.')).toBeVisible();
    await page.getByRole('textbox', { name: 'Brief' }).fill('Try Draftbase and post what you think');
    await page.screenshot({ path: join(SHOTS, `v73-task3-offer-${name}.png`) });
    await page.getByLabel('Your email').fill('founder@example.com');
    await page.getByRole('button', { name: 'Send request' }).click();
    // The first send compiles /b/[code] in a fresh dev server.
    await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/, { timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible();
    const code = new URL(page.url()).pathname.split('/').pop()!;
    const [row] = await db((sql) => sql`select unclaimed, price_cents, format from kit.bookings where code = ${code}`);
    expect(row.unclaimed).toBe(true);
    expect(row.price_cents).toBe(15000);
    expect(row.format).toBe('post');
    const [c] = await db((sql) => sql`select live, placeholder from kit.creators where handle_lc = 'new_voice'`);
    expect(c.live).toBe(false);
    expect(c.placeholder).toBe(true);
  });
}

test('/@new_voice as new_voice itself says This is you', async ({ page }) => {
  await signIn(page, 'new_voice', '/@new_voice');
  await expect(page.getByText('This is you.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send request' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Claim it with' }).first()).toBeVisible();
});
