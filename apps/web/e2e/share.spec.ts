import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { seed } from './helpers/seed';
import { db, paidBooking, row, signIn } from './helpers/booking';

// The server runs with KIT_FIXTURE_X=1, KIT_FAKE_ESCROW=1 and KIT_CRON_SECRET=e2e-cron-secret (playwright.config.ts).
const SHOTS = join(__dirname, '../../../shots');
const SIZES = [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]] as const;
const H = 3600_000;
const BRIEF = 'Show how Draftbase turns a messy idea into a launch post.';
// lib/x/fixture.ts FIXTURE_POSTS: https://draftbase.dev and @devtom
const MAYA_MUST_HAVES = 'https://x.com/maya_builds/status/1870000000000000007';

test.describe.configure({ mode: 'serial' });

test.beforeEach(async () => {
  await seed();
  await db((sql) => sql`update kit.creators set price_video = 540 where handle_lc = 'maya_builds'`);
});

/** A paid booking that maya posts and the sweep pays out ($540). Leaves maya signed in. */
async function releasedBooking(page: Page): Promise<string> {
  const code = await paidBooking(page);
  await signIn(page, 'maya_builds', `/b/${code}`);
  await page.getByLabel('Post link').fill(MAYA_MUST_HAVES);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.getByRole('heading', { name: "It's live" })).toBeVisible();
  const now = Date.now();
  await db((sql) => sql`update kit.bookings set live_at = ${new Date(now - 25 * H)}, flag_by = ${new Date(now - H)} where code = ${code}`);
  const r = await page.request.post('/api/sweep', { headers: { authorization: 'Bearer e2e-cron-secret' } });
  expect(await r.json()).toMatchObject({ moved: 1 });
  expect((await row(code)).state).toBe('released');
  return code;
}

test('devtom sends a request and gets "Post the offer on X"; the OG of a requested code is the site card', async ({ page }) => {
  await signIn(page, 'devtom', '/@maya_builds?book=video');
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: 'Brief' }).fill('Show the new Draftbase dashboard');
  await sheet.getByLabel('Your email').fill('founder@example.com');
  await sheet.getByRole('button', { name: 'Send request' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/, { timeout: 20_000 });
  await expect(page.getByText(/@maya_builds answers by /)).toBeVisible();
  const code = new URL(page.url()).pathname.split('/').pop()!;
  const post = page.getByRole('link', { name: 'Post the offer on X' });
  await expect(post).toHaveAttribute('href', /^https:\/\/x\.com\/intent\/post\?text=Offering%20%40maya_builds/);
  await expect(post).toHaveAttribute('target', '_blank');
  const text = decodeURIComponent((await post.getAttribute('href'))!.split('?text=')[1]);
  expect(text).toMatch(new RegExp(`^Offering @maya_builds \\$540 for a video\\. Paid in USDC on Base 24h after it's live\\. [^ /]+/b/${code}$`));
  for (const [name, size] of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `v73-task5-sent-${name}.png`), fullPage: true });
  }

  // No offer details in a card: a requested code answers the site card.
  const og = await page.request.get(`/b/${code}/opengraph-image`);
  expect(og.status()).toBe(200);
  expect(og.headers()['content-type']).toBe('image/png');
  // The page's preview stays generic.
  await page.goto(`/b/${code}`);
  await expect(page).toHaveTitle('Booking · EarnKit');
});

test('released: maya shares her payout; a stranger sees the receipt and its card; /home has the bio link', async ({ page, context }) => {
  const code = await releasedBooking(page);
  const b = await row(code);

  await page.goto(`/b/${code}`);
  await expect(page.getByRole('heading', { name: '$540 is yours' })).toBeVisible();
  const share = page.getByRole('link', { name: 'Share your payout' });
  await expect(share).toHaveAttribute('href', /^https:\/\/x\.com\/intent\/post\?text=Got%20paid%20%24540%20for%20one%20video/);
  const shared = decodeURIComponent((await share.getAttribute('href'))!.split('?text=')[1]);
  expect(shared).toContain(`Paid in USDC on Base: https://sepolia.basescan.org/tx/${b.capture_tx} `);
  expect(shared).toMatch(new RegExp(`/b/${code}$`));
  for (const [name, size] of SIZES) {
    await page.setViewportSize(size);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, `v73-task5-paid-${name}.png`) });
  }

  // The bio link on /home.
  await page.setViewportSize(SIZES[0][1]);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/home');
  const bio = page.getByRole('region', { name: 'Add this to your X bio' });
  await expect(bio).toContainText('/@maya_builds');
  await bio.getByRole('button', { name: 'Copy' }).click();
  await expect(bio.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^https?:\/\/[^/]+\/@maya_builds$/);
  await bio.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(SHOTS, 'v73-task5-bio-1280.png') });

  // Signed out: the public receipt, never the brief.
  await context.clearCookies();
  for (const [name, size] of SIZES) {
    await page.setViewportSize(size);
    const res = await page.goto(`/b/${code}`);
    expect(res?.status()).toBe(200);
    await expect(page).toHaveURL(`/b/${code}`);
    await expect(page.getByRole('heading', { name: '@maya_builds got paid $540' })).toBeVisible();
    await expect(page.getByText('for a video from @devtom')).toBeVisible();
    await expect(page.getByText('Paid in USDC on Base')).toBeVisible();
    await expect(page.getByRole('link', { name: /Basescan/ })).toHaveAttribute('href', `https://sepolia.basescan.org/tx/${b.capture_tx}`);
    await expect(page.getByRole('link', { name: /See the post/ })).toHaveAttribute('href', MAYA_MUST_HAVES);
    const html = await page.content();
    expect(html).not.toContain(BRIEF);
    expect(html).not.toContain('\u2014');
    await expect(page.getByRole('link', { name: 'Share your payout' })).toHaveCount(0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `v73-task5-receipt-${name}.png`) });
  }
  await expect(page).toHaveTitle('@maya_builds got paid $540 on EarnKit');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
  await expect(page.locator('meta[property="og:image"]').first()).toHaveAttribute('content', new RegExp(`/b/${code}/opengraph-image`));

  // The receipt card.
  const og = await page.request.get(`/b/${code}/opengraph-image`);
  expect(og.status()).toBe(200);
  expect(og.headers()['content-type']).toBe('image/png');
  const png = await og.body();
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(SHOTS, 'v73-task5-og.png'), png);
});
