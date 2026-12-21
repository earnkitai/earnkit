import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed, spendFreeBooking } from './helpers/seed';

// The server runs with KIT_FIXTURE_X=1, KIT_FAKE_ESCROW=1 and KIT_CRON_SECRET=e2e-cron-secret (playwright.config.ts).
const SHOTS = join(__dirname, '../../../shots');
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const SECRET = 'e2e-cron-secret';
const H = 3600_000;
const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}
const row = (code: string) => db(async (sql) => (await sql`select * from kit.bookings where code = ${code}`)[0]);

/** devtom books maya_builds' Video ($540) and pays on Base. Leaves devtom signed in. */
async function book(page: Page): Promise<string> {
  await page.addInitScript((address) => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
  }, PAYER);
  await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent('/@maya_builds?book=video')}`);
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Brief').fill('Show how Draftbase turns a messy idea into a launch post.');
  await sheet.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  await expect(page.getByRole('heading', { name: 'Booked' })).toBeVisible();
  return page.url().split('/b/')[1];
}

const sweep = (page: Page, auth?: string) =>
  page.request.post('/api/sweep', { headers: auth ? { authorization: auth } : {}, failOnStatusCode: false });

test.beforeEach(async ({ page }) => {
  await seed();
  await spendFreeBooking('devtom');
  await page.goto('/x/test-signin?handle=maya_builds&next=/');
  await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET}, payout_via = 'base' where handle_lc = 'maya_builds'`);
});

test('the daily sweep pays Maya: Earned $540, the paid page, and Needs you lists what waits on her', async ({ page }) => {
  // One booking live with its flag window over; the sweep releases it.
  const paid = await book(page);
  const now = Date.now();
  await db(
    (sql) => sql`update kit.bookings set state = 'live', accepted_at = ${new Date(now - 60 * H)}, live_at = ${new Date(now - 50 * H)},
      flag_by = ${new Date(now - 2 * H)}, live_url = 'https://x.com/maya_builds/status/1870000000000000001', post_id = '1870000000000000001',
      post_text = 'Draftbase in one minute', posted_at = ${new Date(now - 50 * H)} where code = ${paid}`,
  );
  // Two more: one funded (Maya replies), one accepted (Maya posts).
  const toReply = await book(page);
  const toPost = await book(page);
  await db((sql) => sql`update kit.bookings set state = 'accepted', accepted_at = now() where code = ${toPost}`);

  expect((await sweep(page)).status()).toBe(401);
  expect((await sweep(page, 'Bearer wrong')).status()).toBe(401);
  expect((await page.request.get('/api/sweep', { failOnStatusCode: false })).status()).toBe(405);
  const r = await sweep(page, `Bearer ${SECRET}`);
  expect(r.status()).toBe(200);
  expect(await r.json()).toMatchObject({ moved: 1 });
  const b = await row(paid);
  expect(b.state).toBe('released');
  expect(b.capture_tx).toMatch(/^0x[0-9a-f]{64}$/);
  // A second run moves nothing.
  expect(await (await sweep(page, `Bearer ${SECRET}`)).json()).toMatchObject({ moved: 0 });

  await page.goto('/x/test-signin?handle=maya_builds&next=/home');
  await expect(page.locator('.hearn')).toHaveText('$540');
  const needs = page.getByRole('list', { name: 'Needs you' });
  const reply = await row(toReply);
  const post = await row(toPost);
  await expect(needs.getByRole('link').filter({ hasText: `Reply by ${day(reply.reply_by)}` })).toHaveAttribute('href', `/b/${toReply}`);
  await expect(needs.getByRole('link').filter({ hasText: `Post by ${day(post.due_at)}` })).toHaveAttribute('href', `/b/${toPost}`);
  await expect(needs.getByRole('listitem')).toHaveCount(2);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task6-home-earned.png'), fullPage: true });

  await page.goto(`/b/${paid}`);
  await expect(page.getByRole('heading', { name: '$540 is yours' })).toBeVisible();
  await expect(page.getByText('In your Base Account, as USDC')).toBeVisible();
  await expect(page.getByRole('link', { name: /Basescan/ })).toHaveAttribute('href', `https://sepolia.basescan.org/tx/${b.capture_tx}`);
  await expect(page.getByRole('link', { name: 'Done' })).toHaveAttribute('href', '/home');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task6-paid.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole('heading', { name: '$540 is yours' })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task6-paid-mobile.png') });
  await page.goto('/home');
  await expect(page.locator('.hearn')).toHaveText('$540');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task6-home-mobile.png'), fullPage: true });

  // An own wallet says so.
  await db((sql) => sql`update kit.creators set payout_via = 'wallet' where handle_lc = 'maya_builds'`);
  await page.goto(`/b/${paid}`);
  await expect(page.getByText('In your wallet, as USDC')).toBeVisible();
});

test('a missed booking whose waiting post expired says so', async ({ page }) => {
  const code = await book(page);
  const now = Date.now();
  await db(async (sql) => {
    await sql`update kit.bookings set state = 'missed', closed_at = now(), accepted_at = ${new Date(now - 300 * H)} where code = ${code}`;
    await sql`insert into kit.booking_events (booking_id, kind, at, data) select id, 'submission_expired', now(), '{}'::jsonb from kit.bookings where code = ${code}`;
  });
  await page.goto(`/x/test-signin?handle=maya_builds&next=${encodeURIComponent(`/b/${code}`)}`);
  await expect(page.getByRole('heading', { name: 'Missed' })).toBeVisible();
  await expect(page.getByText("We couldn't confirm your post in time.")).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task6-missed-expired.png') });
});

test('/admin shows a closed booking that still holds a stale payment', async ({ page }) => {
  const code = await book(page);
  await db((sql) => sql`update kit.bookings set state = 'expired', closed_at = now(), stale_payment_info = payment_info where code = ${code}`);
  await page.goto('/x/test-signin?handle=samokoro&next=/admin');
  const item = page.getByRole('listitem').filter({ hasText: code });
  await expect(item).toContainText('Closed, old payment still held');
  await expect(item.getByRole('button', { name: 'Void old payment' })).toBeVisible();
  await expect(item.getByRole('button', { name: 'Release' })).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task6-admin.png') });
});
