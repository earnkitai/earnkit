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

test('devtom: the first booking is free; the sheet says so and the payment allows no fee', async ({ page }) => {
  await page.goto('/x/test-signin?handle=maya_builds&next=/');
  await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET} where handle_lc = 'maya_builds'`);
  await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent('/@maya_builds?book=video')}`);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('$0 · first booking')).toBeVisible();
  await expect(sheet.locator('.tot')).toContainText('$540');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task5-free-first.png') });
  const code = await book(page);
  const b = await row(code);
  expect(b).toMatchObject({ state: 'funded', fee_waived: true, fee_cents: 0, total_cents: 54000 });
  expect(b.payment_info.maxFeeBps).toBe(0);
  expect(b.payment_info.maxAmount).toBe('540000000');
  await expect(page.getByText('$540 held')).toBeVisible();
});

test('devtom: /bookings lists it; live shows four steps, the post, Saw it and Clicked through; the go link counts once', async ({ page }) => {
  await spendFreeBooking('devtom');
  const code = await book(page);
  const goCode = (await row(code)).go_code as string;
  expect(goCode).toMatch(/^[a-z2-7]{10}$/);

  await page.goto('/bookings');
  await expect(page.getByRole('link', { name: 'Bookings' })).toHaveClass(/on/);
  const item = page.getByRole('listitem').filter({ hasText: 'Video by Maya Chen' });
  await expect(item).toContainText('Waiting for Maya');
  await expect(item).toContainText('$594');

  // The go link: a 302 to the stored link, counted once per IP per day.
  const r1 = await page.request.get(`/go/${goCode}`, { maxRedirects: 0 });
  expect(r1.status()).toBe(302);
  expect(r1.headers()['location']).toBe(LINK);
  await page.request.get(`/go/${goCode}`, { maxRedirects: 0 });
  expect((await row(code)).clicks).toBe(1);
  expect((await page.request.get('/go/aaaaaaaaaa', { maxRedirects: 0 })).status()).toBe(404);
  const stored = await db((sql) => sql`select * from kit.go_clicks`);
  expect(stored).toHaveLength(1);
  expect(stored[0].ip_hash).toMatch(/^[0-9a-f]{64}$/);

  await goLive(code);
  await page.goto(`/b/${code}`);
  await expect(page.getByRole('heading', { name: 'Video by Maya Chen' })).toBeVisible();
  for (const t of ['Funded', 'Accepted', 'Live', 'Paid']) await expect(page.locator('.steps .t', { hasText: new RegExp(`^${t}$`) })).toBeVisible();
  await expect(page.locator('.steps .d', { hasText: /^in 3[01]h$/ })).toBeVisible();
  const post = page.locator('.fvpost');
  await expect(post).toContainText('I gave Draftbase my messiest launch idea.');
  await expect(post).toContainText('@maya_builds · 17h');
  await expect(post.getByText('Paid partnership')).toBeVisible();
  await expect(page.locator('script[src*="platform.twitter.com"]')).toHaveCount(0);
  await expect(page.getByText('Saw it')).toBeVisible();
  await expect(page.getByText('24.6k')).toBeVisible();
  await expect(page.getByText('Clicked through')).toBeVisible();
  await expect(page.locator('.fvn').nth(1)).toHaveText('1');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task5-founder-live.png') });

  await page.goto('/bookings');
  await expect(page.getByRole('listitem').filter({ hasText: 'Video by Maya Chen' })).toContainText('Live');
  await page.screenshot({ path: join(SHOTS, 'v71-task5-bookings.png') });
});

test('devtom: Flag a problem moves it to flagged; the owner sees it on /admin and releases it', async ({ page }) => {
  await spendFreeBooking('devtom');
  const code = await book(page);
  await goLive(code);
  await page.goto(`/b/${code}`);
  await page.getByRole('button', { name: 'Flag a problem' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel("What's wrong? (optional)").fill('The link is missing');
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task5-flag.png') });
  await sheet.getByRole('button', { name: 'Flag it' }).click();
  await expect(page.getByText('You flagged a problem. EarnKit reviews it within 2 days.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Flag a problem' })).toHaveCount(0);
  expect(await row(code)).toMatchObject({ state: 'flagged', flag_note: 'The link is missing' });

  // Not an owner: a 404.
  expect((await page.goto('/admin'))?.status()).toBe(404);
  await page.goto('/x/test-signin?handle=samokoro&next=/admin');
  const item = page.getByRole('listitem').filter({ hasText: code });
  await expect(item).toContainText('Flagged');
  await expect(item).toContainText('The link is missing');
  await page.screenshot({ path: join(SHOTS, 'v71-task5-admin.png') });
  await item.getByRole('button', { name: 'Release' }).click();
  await expect(page.getByText('Nothing needs you.')).toBeVisible();
  const b = await row(code);
  expect(b.state).toBe('released');
  expect(b.capture_tx).toMatch(/^0x[0-9a-f]{64}$/);
});

test('devtom: approving a lower-price change works in one tap', async ({ page }) => {
  await spendFreeBooking('devtom');
  const code = await book(page);
  const b = await row(code);
  const newDue = new Date(new Date(b.due_at).getTime() + 5 * D);
  const change = { dueAt: newDue.toISOString(), note: "I'm away until the 3rd. Can I show the team plan too?", priceCents: 45000, feeCents: 4500, totalCents: 49500, at: new Date().toISOString(), answer: null };
  await db((sql) => sql`update kit.bookings set state = 'change_requested', change = ${sql.json(change)}, change_used = true, reply_by = ${new Date(Date.now() + 48 * H)} where code = ${code}`);
  await page.goto(`/b/${code}`);
  await expect(page.getByText('Maya suggested a change')).toBeVisible();
  await expect(page.getByText('$495')).toBeVisible();
  await expect(page.getByText("I'm away until the 3rd.", { exact: false })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task5-change-answer.png') });
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('heading', { name: 'Video by Maya Chen' })).toBeVisible();
  await expect(page.locator('.fvtot')).toHaveText('$495');
  const a = await row(code);
  expect(a).toMatchObject({ state: 'funded', price_cents: 45000, fee_cents: 4500, total_cents: 49500, salt: b.salt });
  expect(a.change.answer).toBe('approved');
});

test('devtom: a higher-price change is paid on Base, then the old payment comes back', async ({ page }) => {
  await spendFreeBooking('devtom');
  const code = await book(page);
  const b = await row(code);
  const change = { dueAt: new Date(new Date(b.due_at).getTime() + 2 * D).toISOString(), note: null, priceCents: 60000, feeCents: 6000, totalCents: 66000, at: new Date().toISOString(), answer: null };
  await db((sql) => sql`update kit.bookings set state = 'change_requested', change = ${sql.json(change)}, change_used = true, reply_by = ${new Date(Date.now() + 48 * H)} where code = ${code}`);
  await page.goto(`/b/${code}`);
  await expect(page.getByText("You pay $660 on Base. Your $594 comes back once it's in.")).toBeVisible();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('.fvtot')).toHaveText('$660');
  const a = await row(code);
  expect(a).toMatchObject({ state: 'funded', total_cents: 66000, stale_payment_info: null, reauth: null });
  expect(a.salt).not.toBe(b.salt);
  const voids = await db((sql) => sql`select count(*)::int as n from kit.operator_txs where op = 'void' and call->'args'->0->'salt'->>'$n' = ${b.salt}`);
  expect(voids[0].n).toBe(1);
});

test('devtom: after release, Book again opens the sheet with the old brief and link', async ({ page }) => {
  await spendFreeBooking('devtom');
  const code = await book(page);
  await goLive(code);
  await db((sql) => sql`update kit.bookings set state = 'released', released_at = now(), closed_at = now() where code = ${code}`);
  await page.goto(`/b/${code}`);
  await expect(page.getByText('Maya was paid.')).toBeVisible();
  await page.screenshot({ path: join(SHOTS, 'v71-task5-released.png') });
  await page.getByRole('link', { name: 'Book again' }).click();
  await expect(page).toHaveURL(new RegExp(`/@maya_builds\\?book=video&brief=${code}$`));
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByLabel('Brief')).toHaveValue(BRIEF);
  await expect(sheet.getByLabel('Your link (optional)')).toHaveValue(LINK);
  await page.screenshot({ path: join(SHOTS, 'v71-task5-book-again.png') });
  // Someone else's booking code prefills nothing.
  await page.goto(`/x/test-signin?handle=ana_ships&next=${encodeURIComponent(`/@maya_builds?book=video&brief=${code}`)}`);
  await expect(page.getByRole('dialog').getByLabel('Brief')).toHaveValue('');
  // /bookings offers it too.
  await page.goto(`/x/test-signin?handle=devtom&next=/bookings`);
  await expect(page.getByRole('listitem').filter({ hasText: 'Video by Maya Chen' }).getByRole('link', { name: 'Book again' })).toBeVisible();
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
