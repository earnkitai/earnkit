import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed, spendFreeBooking } from './helpers/seed';

// The server runs with KIT_FIXTURE_X=1 and KIT_FAKE_ESCROW=1 and no RESEND_API_KEY: nothing is mailed,
// each row records email_error 'no key', and the bell works the same.
const SHOTS = join(__dirname, '../../../shots');
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const DEAD = '0x000000000000000000000000000000000000dEaD';

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}

/** maya_builds is live at $540 a video with a saved wallet; devtom, named Draftbase, sends a request. Returns the code. */
async function draftbaseRequestsMaya(page: Page): Promise<string> {
  await page.goto('/x/test-signin?handle=maya_builds&next=/');
  await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET}, email = 'maya@example.com' where handle_lc = 'maya_builds'`);
  await page.goto('/x/test-signin?handle=devtom&next=/');
  await db((sql) => sql`update kit.creators set name = 'Draftbase' where handle_lc = 'devtom'`);
  await page.goto('/@maya_builds?book=video');
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: 'Brief' }).fill('Show how Draftbase turns a messy idea into a launch post in one minute.');
  await sheet.getByLabel('Your email').fill('founder@example.com');
  await sheet.getByRole('button', { name: 'Send request' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  return page.url().split('/b/')[1];
}

test.beforeEach(async () => {
  await seed();
  await spendFreeBooking('devtom');
});

test('the bell: a dot after a request, the item links to it, the dot clears once opened', async ({ page }) => {
  const code = await draftbaseRequestsMaya(page);
  // The founder has nothing new.
  await expect(page.getByRole('button', { name: 'Notifications' })).toBeVisible();
  await expect(page.locator('.belldot')).toHaveCount(0);

  await page.goto('/x/test-signin?handle=maya_builds&next=/home');
  await expect(page).toHaveURL(/\/home$/);
  const bell = page.getByRole('button', { name: 'Notifications' });
  await expect(bell).toBeVisible();
  await expect(page.locator('.belldot')).toBeVisible();
  const row = await db(async (sql) => (await sql`select * from kit.notifications where booking_code = ${code}`)[0]);
  expect(row.user_x_id).toBe('fx-maya_builds');
  expect(row.email_error).toBe('no key');

  await bell.click();
  const item = page.getByRole('link', { name: 'Draftbase wants a video · $540' });
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('href', `/b/${code}`);
  await expect(page.locator('.belldot')).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v72-task7-bell.png') });

  await page.reload();
  await expect(page.getByRole('button', { name: 'Notifications' })).toBeVisible();
  await expect(page.locator('.belldot')).toHaveCount(0);
  await page.getByRole('button', { name: 'Notifications' }).click();
  await item.click();
  await expect(page).toHaveURL(new RegExp(`/b/${code}$`));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/home');
  await page.getByRole('button', { name: 'Notifications' }).click();
  await expect(page.getByRole('link', { name: 'Draftbase wants a video · $540' })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v72-task7-bell-mobile.png') });
});

test('Accept sends the founder a bell item to pay, in the same words as the email', async ({ page }) => {
  const code = await draftbaseRequestsMaya(page);
  // The founder has nothing new yet.
  await expect(page.locator('.belldot')).toHaveCount(0);
  await page.goto(`/x/test-signin?handle=maya_builds&next=${encodeURIComponent(`/b/${code}`)}`);
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByRole('dialog', { name: 'Accept' }).getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByRole('heading', { name: /Waiting for .* to pay \$540/ })).toBeVisible();
  await page.goto('/x/test-signin?handle=devtom&next=/');
  const bell = page.getByRole('button', { name: 'Notifications' });
  await expect(page.locator('.belldot')).toBeVisible();
  await bell.click();
  const item = page.getByRole('link', { name: /@maya_builds said yes\. Pay \$594 to lock it\./ });
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('href', `/b/${code}`);
  const rows = await db((sql) => sql`select kind, title, user_x_id from kit.notifications where booking_code = ${code} order by id`);
  expect(rows.map((r) => [r.kind, r.user_x_id])).toEqual([['requested', 'fx-maya_builds'], ['accepted', 'fx-devtom']]);
  expect(rows[1].title).not.toMatch(/held|locked/);
});

test("a stranger's call to the notifications API gets 401", async ({ request }) => {
  expect((await request.get('/api/notifications')).status()).toBe(401);
  expect((await request.post('/api/notifications')).status()).toBe(401);
});

test('nobody goes live without an email, as they would not hear that they were booked', async ({ page }) => {
  await seed(false);
  await page.goto('/x/test-signin?handle=maya_builds&next=/claim');
  await page.getByRole('textbox', { name: 'Post price', exact: true }).fill('180');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page.locator('main').getByRole('alert')).toHaveText('Add your email, so we can tell you what happens next.');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page.locator('main').getByRole('alert')).toHaveText("That isn't an email address.");
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
  const email = await db(async (sql) => (await sql`select email from kit.creators where handle_lc = 'maya_builds'`)[0].email);
  expect(email).toBe('maya@example.com');
});

test('a saved email shows in creator home with Edit', async ({ page }) => {
  await seed(false);
  await page.goto('/x/test-signin?handle=maya_builds&next=/claim');
  await page.getByRole('textbox', { name: 'Post price', exact: true }).fill('180');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
  await db((sql) => sql`update kit.creators set email = null where handle_lc = 'maya_builds'`);
  await page.goto('/home');
  const field = page.getByRole('textbox', { name: /Email for bookings|Add your email/ });
  await field.fill('maya@');
  await page.getByRole('button', { name: 'Save email' }).click();
  await expect(page.getByText("That isn't an email address.")).toBeVisible();
  await field.fill('maya@example.com');
  await page.getByRole('button', { name: 'Save email' }).click();
  await expect(page.locator('.hemailv')).toHaveText('maya@example.com');
  await expect(page.getByRole('button', { name: 'Edit email' })).toBeVisible();
});
