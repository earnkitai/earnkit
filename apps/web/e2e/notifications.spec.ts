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

/** maya_builds is live at $540 a video; devtom, named Draftbase, books and pays. Returns the code. */
async function draftbaseBooksMaya(page: Page): Promise<string> {
  await page.goto('/x/test-signin?handle=maya_builds&next=/');
  await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET}, email = 'maya@example.com' where handle_lc = 'maya_builds'`);
  await page.addInitScript((address) => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
  }, PAYER);
  await page.goto('/x/test-signin?handle=devtom&next=/');
  await db((sql) => sql`update kit.creators set name = 'Draftbase' where handle_lc = 'devtom'`);
  await page.goto('/@maya_builds?book=video');
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Brief').fill('Show how Draftbase turns a messy idea into a launch post in one minute.');
  await sheet.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  return page.url().split('/b/')[1];
}

test.beforeEach(async () => {
  await seed();
  await spendFreeBooking('devtom');
});

test('the bell: a dot after a booking, the item links to it, the dot clears once opened', async ({ page }) => {
  const code = await draftbaseBooksMaya(page);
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
  const item = page.getByRole('link', { name: 'Draftbase booked you · $540' });
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('href', `/b/${code}`);
  await expect(page.locator('.belldot')).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task9-bell.png') });

  await page.reload();
  await expect(page.getByRole('button', { name: 'Notifications' })).toBeVisible();
  await expect(page.locator('.belldot')).toHaveCount(0);
  await page.getByRole('button', { name: 'Notifications' }).click();
  await item.click();
  await expect(page).toHaveURL(new RegExp(`/b/${code}$`));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/home');
  await page.getByRole('button', { name: 'Notifications' }).click();
  await expect(page.getByRole('link', { name: 'Draftbase booked you · $540' })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task9-bell-mobile.png') });
});

test("a stranger's call to the notifications API gets 401", async ({ request }) => {
  expect((await request.get('/api/notifications')).status()).toBe(401);
  expect((await request.post('/api/notifications')).status()).toBe(401);
});

test('the email ask: Skip goes live with no email', async ({ page }) => {
  await seed(false);
  await page.goto('/x/test-signin?handle=maya_builds&next=/claim');
  await page.getByRole('button', { name: 'Go live' }).click();
  const sheet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await sheet.getByRole('button', { name: 'Use my own wallet' }).click();
  await sheet.getByRole('textbox', { name: 'Wallet address or name' }).fill(DEAD);
  await sheet.getByRole('button', { name: 'Next' }).click();
  await expect(sheet.getByText('Where should we tell you about bookings?')).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v71-task9-email-ask.png') });
  await sheet.getByRole('button', { name: 'Skip' }).click();
  await expect(page).toHaveURL(/\/live$/);
  const email = await db(async (sql) => (await sql`select email from kit.creators where handle_lc = 'maya_builds'`)[0].email);
  expect(email).toBeNull();
});

test('the email ask: a saved email shows in creator home with Edit', async ({ page }) => {
  await seed(false);
  await page.goto('/x/test-signin?handle=maya_builds&next=/claim');
  await page.getByRole('button', { name: 'Go live' }).click();
  const sheet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await sheet.getByRole('button', { name: 'Use my own wallet' }).click();
  await sheet.getByRole('textbox', { name: 'Wallet address or name' }).fill(DEAD);
  await sheet.getByRole('button', { name: 'Next' }).click();
  const field = sheet.getByRole('textbox', { name: 'Where should we tell you about bookings?' });
  await field.fill('maya@');
  await sheet.getByRole('button', { name: 'Go live' }).click();
  await expect(sheet.getByText("That isn't an email address.")).toBeVisible();
  await field.fill('maya@example.com');
  await sheet.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
  await page.goto('/home');
  await expect(page.locator('.hemailv')).toHaveText('maya@example.com');
  await expect(page.getByRole('button', { name: 'Edit email' })).toBeVisible();
});
