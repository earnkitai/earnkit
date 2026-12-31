import { test, expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { seed } from './helpers/seed';

const DEAD = '0x000000000000000000000000000000000000dEaD';
const MAYA_BASE = '0x5a5A5a5a5A5a5a5a5a5A5a5A5A5a5a5A5A5A5A5A';

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}

/** maya_builds signed in and live (claim seeds her x_profiles row via lookupSelf), numbers 2 days old. */
async function liveMaya(page: Page) {
  await seed(false);
  await page.goto('/x/test-signin?handle=maya_builds&next=/claim');
  await expect(page.getByRole('heading', { name: 'Set your prices' })).toBeVisible();
  await db(async (sql) => {
    await sql`update kit.creators set live = true, price_post = 180, price_video = 540, price_podcast = 300,
      payout_address = ${DEAD}, topics = ${['AI']} where handle_lc = 'maya_builds'`;
    await sql`update kit.x_profiles set fetched_at = now() - interval '2 days' where handle_lc = 'maya_builds'`;
  });
  await page.goto('/home');
  await expect(page).toHaveURL(/\/home$/);
}

test('signed out, /home goes to X sign-in', async ({ page }) => {
  const res = await page.request.get('/home', { maxRedirects: 0 });
  expect(res.status()).toBeGreaterThanOrEqual(300);
  expect(res.headers()['location']).toContain('/x/start?next=/home');
});

test('signed in without a page of their own, /home goes to their bookings, with both ways on', async ({ page }) => {
  await seed(false);
  await page.goto('/x/test-signin?handle=maya_builds&next=/home');
  await expect(page).toHaveURL(/\/bookings$/);
  await expect(page.locator('main').getByRole('link', { name: 'Find creators' })).toHaveAttribute('href', '/creators');
  await expect(page.locator('main').getByRole('link', { name: 'Get paid to post' })).toHaveAttribute('href', '/creators/join');
});

test('home shows earned, the page link, prices, topics', async ({ page }) => {
  await liveMaya(page);
  await expect(page.getByText('Earned')).toBeVisible();
  await expect(page.locator('.hearn')).toHaveText('$0');
  await expect(page.getByRole('button', { name: /\/@maya_builds/ }).first()).toBeVisible();
  await expect(page.getByText('Post $180')).toBeVisible();
  await expect(page.getByText('Video $540')).toBeVisible();
  await expect(page.getByText('Podcast $300')).toBeVisible();
  await expect(page.getByRole('button', { name: 'AI', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Paid to 0x0000…dEaD')).toBeVisible();
});

test('edit Video to 600, reload, still 600', async ({ page }) => {
  await liveMaya(page);
  await page.getByRole('button', { name: 'Edit prices' }).click();
  const video = page.getByRole('textbox', { name: 'Video price' });
  await video.fill('600');
  await video.blur();
  await page.getByRole('button', { name: 'Save prices' }).click();
  await expect(page.getByText('Video $600')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Video $600')).toBeVisible();
});

test('a topic toggle persists, and a fourth is not allowed', async ({ page }) => {
  await liveMaya(page);
  const design = page.getByRole('button', { name: 'Design' });
  await expect(design).toHaveAttribute('aria-pressed', 'false');
  await design.click();
  await expect(design).toHaveAttribute('aria-pressed', 'true');
  await page.waitForLoadState('networkidle');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Design' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Crypto' }).click();
  await expect(page.getByRole('button', { name: 'Crypto' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Startups' })).toBeDisabled();
});

test('refresh once, then "Updated today already"', async ({ page }) => {
  await liveMaya(page);
  const btn = page.getByRole('button', { name: 'Refresh my numbers' });
  await btn.click();
  await expect(page.getByText('Numbers updated')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Refresh my numbers' }).click();
  await expect(page.getByText('Updated today already')).toBeVisible();
});

test('email: bad format is refused, a good one saves, blank clears', async ({ page }) => {
  await liveMaya(page);
  const field = page.getByRole('textbox', { name: /Email for bookings|Add your email/ });
  await field.fill('maya@');
  await page.getByRole('button', { name: 'Save email' }).click();
  await expect(page.getByText("That isn't an email address.")).toBeVisible();
  await field.fill('maya@example.com');
  await page.getByRole('button', { name: 'Save email' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  await page.reload();
  // Task 9: a saved email shows as text with Edit.
  await expect(page.locator('.hemailv')).toHaveText('maya@example.com');
  await page.getByRole('button', { name: 'Edit email' }).click();
  await expect(page.getByRole('textbox', { name: /Email for bookings|Add your email/ })).toHaveValue('maya@example.com');
  await page.getByRole('textbox', { name: /Email for bookings|Add your email/ }).fill('');
  await page.getByRole('button', { name: 'Save email' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  const email = await db(async (sql) => (await sql`select email from kit.creators where handle_lc = 'maya_builds'`)[0].email);
  expect(email).toBeNull();
});

test('payout: change to a basename, confirm, applies to new bookings', async ({ page }) => {
  await liveMaya(page);
  await expect(page.getByText('Applies to new bookings.').first()).toBeVisible();
  await page.getByRole('button', { name: 'Change payout wallet' }).click();
  const sheet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await sheet.getByRole('button', { name: 'Use my own wallet' }).click();
  const field = sheet.getByRole('textbox', { name: 'Wallet address or name' });
  await field.fill('nobody.base.eth');
  await sheet.getByRole('button', { name: 'Next' }).click();
  await expect(sheet.getByText("We couldn't find that name.")).toBeVisible();
  await field.fill('Maya.base.eth');
  await sheet.getByRole('button', { name: 'Next' }).click();
  await expect(sheet.getByText('Paid to maya.base.eth')).toBeVisible();
  await expect(sheet.getByText('0x5a5A…5A5A')).toBeVisible();
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('Paid to maya.base.eth')).toBeVisible();
  const row = await db(async (sql) => (await sql`select payout_address, payout_name from kit.creators where handle_lc = 'maya_builds'`)[0]);
  expect(row).toEqual({ payout_address: MAYA_BASE, payout_name: 'maya.base.eth' });
});

test('payout sheet: Paste fills the field, Change goes back', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await liveMaya(page);
  await page.evaluate((t) => navigator.clipboard.writeText(t), 'vitalik.eth');
  await page.getByRole('button', { name: 'Change payout wallet' }).click();
  const sheet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await sheet.getByRole('button', { name: 'Use my own wallet' }).click();
  await sheet.getByRole('button', { name: 'Paste' }).click();
  await expect(sheet.getByRole('textbox', { name: 'Wallet address or name' })).toHaveValue('vitalik.eth');
  await sheet.getByRole('button', { name: 'Next' }).click();
  await expect(sheet.getByText('Paid to vitalik.eth')).toBeVisible();
  await sheet.getByRole('button', { name: 'Change' }).click();
  await expect(sheet.getByRole('button', { name: 'Get paid on Base' })).toBeVisible();
});

test('Who can request: Anyone, Verified and Min followers with a number save and survive reload', async ({ page }) => {
  await liveMaya(page);
  const seg = page.getByRole('radiogroup', { name: 'Who can request' });
  await expect(seg.getByRole('radio', { name: 'Anyone' })).toHaveAttribute('aria-checked', 'true');
  await seg.getByRole('radio', { name: 'Verified' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Verified' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('radio', { name: 'Min followers' }).click();
  const n = page.getByRole('textbox', { name: 'Minimum followers' });
  await n.fill('0');
  await page.getByRole('button', { name: 'Save minimum followers' }).click();
  await expect(page.getByText('Pick a number from 1 to 10,000,000.')).toBeVisible();
  await n.fill('2,500');
  await page.getByRole('button', { name: 'Save minimum followers' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Min followers' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('textbox', { name: 'Minimum followers' })).toHaveValue('2500');
  await page.getByRole('radio', { name: 'Anyone' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  const row = await db(async (sql) => (await sql`select request_rule, request_min_followers from kit.creators where handle_lc = 'maya_builds'`)[0]);
  expect(row).toEqual({ request_rule: 'anyone', request_min_followers: null });
});

test("I don't do saves, survives reload, and clears", async ({ page }) => {
  await liveMaya(page);
  const f = page.getByRole('textbox', { name: "I don't do" });
  await f.fill('Gambling and adult');
  await page.getByRole('button', { name: "Save I don't do" }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('textbox', { name: "I don't do" })).toHaveValue('Gambling and adult');
  await page.getByRole('textbox', { name: "I don't do" }).fill('');
  await page.getByRole('button', { name: "Save I don't do" }).click();
  await expect(page.getByText('Saved')).toBeVisible();
  const w = await db(async (sql) => (await sql`select wont_do from kit.creators where handle_lc = 'maya_builds'`)[0].wont_do);
  expect(w).toBeNull();
});

test('Formats: Podcast turns on and survives reload; the last format cannot be turned off', async ({ page }) => {
  await liveMaya(page);
  const post = page.getByRole('button', { name: 'Post', exact: true });
  const video = page.getByRole('button', { name: 'Video', exact: true });
  const pod = page.getByRole('button', { name: 'Podcast', exact: true });
  await expect(post).toHaveAttribute('aria-pressed', 'true');
  await expect(video).toHaveAttribute('aria-pressed', 'true');
  await expect(pod).toHaveAttribute('aria-pressed', 'false');
  await pod.click();
  await expect(pod).toHaveAttribute('aria-pressed', 'true');
  await page.waitForLoadState('networkidle');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Podcast', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await page.getByRole('button', { name: 'Video', exact: true }).click();
  await page.getByRole('button', { name: 'Quote post', exact: true }).click();
  await page.getByRole('button', { name: 'Podcast', exact: true }).click();
  await expect(page.getByText('Keep at least one format on.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Podcast', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('sign out posts and lands signed out', async ({ page }) => {
  await liveMaya(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/$/);
  const res = await page.request.get('/home', { maxRedirects: 0 });
  expect(res.headers()['location']).toContain('/x/start?next=/home');
});
