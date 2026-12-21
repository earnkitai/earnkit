import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed, spendFreeBooking } from './helpers/seed';

// The server runs with KIT_FIXTURE_X=1 and KIT_FAKE_ESCROW=1 (playwright.config.ts).
const SHOTS = join(__dirname, '../../../shots');
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const BRIEF = 'Show how Draftbase turns a messy idea into a launch post in one minute.';
// lib/x/fixture.ts FIXTURE_POSTS
const MAYA_LIVE = 'https://x.com/maya_builds/status/1870000000000000001';
const TOM_POST = 'https://x.com/devtom/status/1870000000000000002';
const MAYA_REPOST = 'https://x.com/maya_builds/status/1870000000000000004';
const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}

/** maya_builds (signed in once, so her row is the fixture account) is live; devtom books her Video and pays. */
async function fundedBooking(page: Page): Promise<string> {
  await page.goto('/x/test-signin?handle=maya_builds&next=/');
  await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET} where handle_lc = 'maya_builds'`);
  await page.addInitScript((address) => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
  }, PAYER);
  await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent('/@maya_builds?book=video')}`);
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Brief').fill(BRIEF);
  await sheet.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  await expect(page.getByRole('heading', { name: 'Booked' })).toBeVisible();
  const code = page.url().split('/b/')[1];
  await page.goto(`/x/test-signin?handle=maya_builds&next=${encodeURIComponent(`/b/${code}`)}`);
  return code;
}

const row = (code: string) => db(async (sql) => (await sql`select * from kit.bookings where code = ${code}`)[0]);

test.beforeEach(async () => {
  await seed();
  // devtom's first booking would be free (change.test.ts, booking-founder.spec.ts): these check the 10% fee.
  await spendFreeBooking('devtom');
});

test('maya_builds: funded, accept, paste a post, live', async ({ page }) => {
  const code = await fundedBooking(page);
  const due = new Date((await row(code)).due_at);
  await expect(page.getByText('$540', { exact: true })).toBeVisible();
  await expect(page.getByText('Funded', { exact: true })).toBeVisible();
  await expect(page.getByText(`Video · by ${day(due)}`)).toBeVisible();
  await expect(page.getByText(BRIEF)).toBeVisible();
  await expect(page.getByText('Tom Reyes', { exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task4-funded.png') });

  await page.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByRole('heading', { name: 'Accepted' })).toBeVisible();
  await expect(page.getByText('Turn on Paid partnership when you post on X.')).toBeVisible();
  const field = page.getByLabel('Post link');
  await expect(field).toBeVisible();
  await expect(page.getByText(`by ${day(due)}`)).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task4-accepted.png') });

  // Someone else's post is refused with one line, and nothing moves.
  await field.fill(TOM_POST);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.locator('.cberr')).toHaveText("That post isn't from @maya_builds.");
  await field.fill(MAYA_REPOST);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.locator('.cberr')).toHaveText("Post it yourself. Reposts don't count.");
  await field.fill('https://example.com/nope');
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.locator('.cberr')).toHaveText('Paste a link to your post on X.');
  expect((await row(code)).state).toBe('accepted');
  // Two X reads so far (wrong author, repost); the non-X link cost nothing.
  expect((await row(code)).post_checks).toBe(2);

  await field.fill(MAYA_LIVE);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.getByRole('heading', { name: "It's live" })).toBeVisible();
  await expect(page.getByRole('link', { name: 'See your post' })).toHaveAttribute('href', MAYA_LIVE);
  const b = await row(code);
  expect(b).toMatchObject({ state: 'live', post_id: '1870000000000000001', live_url: MAYA_LIVE, impressions: 1200 });
  expect(b.flag_by).toBeTruthy();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task4-live.png') });
});

test('maya_builds: change the date by 5 days with a note, sent to the founder', async ({ page }) => {
  const code = await fundedBooking(page);
  const due = new Date((await row(code)).due_at);
  const later = new Date(due.getTime() + 5 * 86_400_000);
  await page.getByRole('button', { name: 'Change' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Suggest a change' })).toBeVisible();
  await sheet.getByLabel('Post by').fill(later.toISOString().slice(0, 10));
  await sheet.getByLabel('Note').fill("I'm away until the 3rd. Can I show the team plan too?");
  const send = sheet.getByRole('button', { name: 'Send to Tom Reyes' });
  await expect(send).toBeVisible();
  await expect(sheet.getByText(day(later), { exact: true })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task4-change.png') });
  await send.click();

  await expect(page.getByRole('heading', { name: 'Change sent' })).toBeVisible();
  await expect(page.getByText("I'm away until the 3rd. Can I show the team plan too?", { exact: false })).toBeVisible();
  const b = await row(code);
  expect(b.state).toBe('change_requested');
  expect(new Date(b.change.dueAt).getTime()).toBe(later.getTime());
  expect(b.change.note).toBe("I'm away until the 3rd. Can I show the team plan too?");
  expect(b.change.priceCents).toBeNull();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task4-change-sent.png') });
});

test('maya_builds: decline with Busy; the founder is refunded with one void', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const code = await fundedBooking(page);
  await page.getByRole('button', { name: 'Decline' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Decline?' })).toBeVisible();
  await expect(sheet.getByText('Tom Reyes gets their $594 back right away.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Busy' }).click();
  await expect(sheet.getByRole('button', { name: 'Busy' })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(SHOTS, 'v71-task4-decline.png') });
  await sheet.getByRole('button', { name: 'Decline' }).click();

  await expect(page.getByRole('heading', { name: 'Declined' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept' })).toHaveCount(0);
  const b = await row(code);
  expect(b).toMatchObject({ state: 'declined', decline_reason: 'Busy' });
  expect(b.void_tx).toMatch(/^0x[0-9a-f]{64}$/);
  const [{ n }] = await db((sql) => sql`select count(*)::int as n from kit.operator_txs where booking_id = ${b.id} and op = 'void'`);
  expect(n).toBe(1);
  await page.screenshot({ path: join(SHOTS, 'v71-task4-declined.png') });
});

test('a stranger gets a 404, and so does an unknown code', async ({ page }) => {
  const code = await fundedBooking(page);
  await page.goto('/x/test-signin?handle=ana_ships&next=/');
  expect((await page.goto(`/b/${code}`))?.status()).toBe(404);
  expect((await page.goto('/b/aaaaaaaaaa'))?.status()).toBe(404);
});
