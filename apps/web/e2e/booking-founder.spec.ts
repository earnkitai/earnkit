import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed, spendFreeBooking } from './helpers/seed';

// The server runs with KIT_FIXTURE_X=1, KIT_FAKE_ESCROW=1 and KIT_OWNER_X_IDS=fx-samokoro (playwright.config.ts).
const SHOTS = join(__dirname, '../../../shots');
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const BRIEF = 'Show how Draftbase turns a messy idea into a launch post in one minute.';
const LINK = 'https://draftbase.app/';
const POST_TEXT = 'I gave Draftbase my messiest launch idea. One minute later I had this. earnkit.com/go/';
const H = 3600_000;
const D = 24 * H;

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}
const row = (code: string) => db(async (sql) => (await sql`select * from kit.bookings where code = ${code}`)[0]);

/** maya_builds is live with a payout wallet; devtom books her Video with a link and pays on Base. Leaves devtom signed in on /b/<code>. */
async function book(page: Page, opts: { link?: boolean } = {}): Promise<string> {
  await page.goto('/x/test-signin?handle=maya_builds&next=/');
  await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET} where handle_lc = 'maya_builds'`);
  await page.addInitScript((address) => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
  }, PAYER);
  await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent('/@maya_builds?book=video')}`);
  const sheet = page.getByRole('dialog');
  if (opts.link !== false) await sheet.getByLabel('Your link (optional)').fill(LINK);
  await sheet.getByLabel('Brief').fill(BRIEF);
  await sheet.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  await expect(page.getByRole('heading', { name: 'Booked' })).toBeVisible();
  return page.url().split('/b/')[1];
}

/** What Maya's side does (her accept and the post check are covered by booking-creator.spec.ts). */
async function goLive(code: string) {
  const b = await row(code);
  const now = Date.now();
  await db(
    (sql) => sql`update kit.bookings set state = 'live', accepted_at = ${new Date(now - 20 * H)}, live_at = ${new Date(now - 17 * H)},
      flag_by = ${new Date(now + 31 * H)}, live_url = 'https://x.com/maya_builds/status/1870000000000000001', post_id = '1870000000000000001',
      post_text = ${POST_TEXT + b.go_code}, posted_at = ${new Date(now - 17 * H)}, impressions = 24600 where code = ${code}`,
  );
}

test.beforeEach(async () => {
  await seed();
});

test('Home shows the founder line only from 10 live creators, owners not counted', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Launching something\? Book creators on X\./ })).toHaveCount(0);
  await db(async (sql) => {
    for (let i = 0; i < 4; i++) await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, live) values (${`e2e-x${i}`}, ${`extra${i}`}, ${`extra${i}`}, ${`Extra ${i}`}, true)`;
    await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, live) values ('fx-samokoro', 'samokoro2', 'samokoro2', 'Owner', true)`;
  });
  await page.goto('/');
  // 6 seeded live + 4 = 10 (the owner's row does not count).
  const line = page.getByRole('link', { name: /Launching something\? Book creators on X\./ });
  await expect(line).toBeVisible();
  await expect(line).toHaveAttribute('href', '/creators');
  await page.screenshot({ path: join(SHOTS, 'v71-task5-home-line.png') });
  await db((sql) => sql`update kit.creators set live = false where x_user_id = 'e2e-x0'`);
  await page.goto('/');
  await expect(line).toHaveCount(0);
});
