import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed, spendFreeBooking } from './helpers/seed';

// Needs the server started with KIT_FAKE_ESCROW=1 (playwright.config.ts): the escrow is the in-memory fake.
const SHOTS = join(__dirname, '../../../shots');
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}

/** Playwright's stand-in for Base Account: records what it was asked to sign. */
async function testSigner(page: Page, balance?: string) {
  await page.addInitScript(
    ({ address, balance }) => {
      const w = window as unknown as Record<string, unknown>;
      w.__kitTestSigner = {
        address,
        balance,
        signTypedData: async (json: string) => {
          w.__kitSigned = json;
          return `0x${'11'.repeat(65)}`;
        },
      };
    },
    { address: PAYER, balance },
  );
}

test.beforeEach(async () => {
  await seed();
  // devtom's first booking would be free (change.test.ts, booking-founder.spec.ts): these check the 10% fee.
  await spendFreeBooking('devtom');
  await db((sql) => sql`update kit.creators set price_video = 540, payout_address = ${MAYA_WALLET} where handle_lc = 'maya_builds'`);
});

test('signed out: Continue with X comes first, back to this sheet; the money rows show', async ({ page }) => {
  await page.goto('/@maya_builds?book=video');
  const sheet = page.getByRole('dialog');
  const cx = sheet.getByRole('link', { name: 'Continue with X' });
  await expect(cx).toHaveAttribute('href', `/x/start?next=${encodeURIComponent('/@maya_builds?book=video')}`);
  await expect(sheet.getByText('$540')).toBeVisible();
  await expect(sheet.getByText('$54', { exact: true })).toBeVisible();
  await expect(sheet.getByText('$594')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Pay on Base' })).toHaveCount(0);
  await page.screenshot({ path: join(SHOTS, 'v71-task3-signed-out.png') });
});

test('devtom books maya_builds Video, pays on Base, sees Booked; the booking is funded', async ({ page }) => {
  await testSigner(page);
  await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent('/@maya_builds?book=video')}`);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('tab', { name: 'Video' })).toHaveAttribute('aria-selected', 'true');
  await expect(sheet.getByText('$540')).toBeVisible();
  await expect(sheet.getByText('$54', { exact: true })).toBeVisible();
  await expect(sheet.getByText('$594')).toBeVisible();
  await sheet.getByLabel('Brief').fill('Show how Draftbase turns a messy idea into a launch post in one minute.');
  await page.screenshot({ path: join(SHOTS, 'v71-task3-sheet.png') });

  await sheet.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  await expect(page.getByRole('heading', { name: 'Booked' })).toBeVisible();
  await expect(page.getByText('$594 held')).toBeVisible();
  await expect(page.getByText('on Base', { exact: true })).toBeVisible();
  await expect(page.getByText('Maya accepts')).toBeVisible();
  await expect(page.getByText('Video live')).toBeVisible();
  await expect(page.getByText('If not, it comes back to you.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Basescan' })).toHaveAttribute('href', /^https:\/\/sepolia\.basescan\.org\/tx\/0x[0-9a-f]{64}$/);
  await expect(page.getByRole('link', { name: 'Done' })).toHaveAttribute('href', '/@maya_builds');
  await page.waitForTimeout(300); // the card's entry animation
  await page.screenshot({ path: join(SHOTS, 'v71-task3-booked.png') });

  const code = page.url().split('/b/')[1];
  const [b] = await db((sql) => sql`
    select b.state, b.price_cents, b.fee_cents, b.total_cents, b.payer, b.auth_tx, b.brief, c.handle_lc as creator
    from kit.bookings b join kit.creators c on c.id = b.creator_id where b.code = ${code}`);
  expect(b).toMatchObject({ state: 'funded', price_cents: 54000, fee_cents: 5400, total_cents: 59400, creator: 'maya_builds', payer: PAYER });
  expect(b.auth_tx).toMatch(/^0x[0-9a-f]{64}$/);
  // What the wallet signed: USDC ReceiveWithAuthorization for the total, from the connected wallet.
  const signed = JSON.parse((await page.evaluate(() => (window as unknown as { __kitSigned?: string }).__kitSigned)) ?? 'null');
  expect(signed.primaryType).toBe('ReceiveWithAuthorization');
  expect(signed.message.value).toBe('594000000');
  expect(signed.message.from).toBe(PAYER);
  expect(signed.domain.chainId).toBe(84532);
  expect(signed.types.EIP712Domain).toHaveLength(4);
  const [{ n }] = await db((sql) => sql`select count(*)::int as n from kit.operator_txs t join kit.bookings b on b.id = t.booking_id where b.code = ${code} and t.op = 'authorize'`);
  expect(n).toBe(1);
});

test('short of USDC: "You need $594 USDC on Base." with Add funds; nothing is charged', async ({ page }) => {
  await testSigner(page, '1000000');
  await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent('/@maya_builds?book=video')}`);
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Brief').fill('Show the app.');
  await sheet.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(sheet.getByText('You need $594 USDC on Base.')).toBeVisible();
  await expect(sheet.getByRole('link', { name: 'Add funds' })).toHaveAttribute('href', 'https://keys.coinbase.com');
  await page.screenshot({ path: join(SHOTS, 'v71-task3-short.png') });
  const [{ n }] = await db((sql) => sql`select count(*)::int as n from kit.bookings where state = 'funded'`);
  expect(n).toBe(0);
});

test('a brief is required before paying', async ({ page }) => {
  await testSigner(page);
  await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent('/@maya_builds?book=post')}`);
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Add a brief.');
  const [{ n }] = await db((sql) => sql`select count(*)::int as n from kit.bookings where code <> 'spentfree2'`);
  expect(n).toBe(0);
});

test('on a phone the sheet rises from the bottom', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await testSigner(page);
  await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent('/@maya_builds?book=video')}`);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('button', { name: 'Pay on Base' })).toBeVisible();
  await page.waitForTimeout(400); // the rise animation
  const box = (await sheet.boundingBox())!;
  expect(Math.round(box.y + box.height)).toBeGreaterThanOrEqual(843);
  expect(box.width).toBeGreaterThanOrEqual(389);
  await page.screenshot({ path: join(SHOTS, 'v71-task3-phone.png') });
});

test("a creator on their own page can't book themselves", async ({ page }) => {
  // Signing in as the fixture maya_builds takes the handle over from the seeded row: make that one live.
  await page.goto('/x/test-signin?handle=maya_builds&next=/');
  await db((sql) => sql`update kit.creators set live = true, price_post = 180, payout_address = ${MAYA_WALLET} where handle_lc = 'maya_builds'`);
  await page.goto('/@maya_builds?book=post');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('This is your page.', { exact: false })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Pay on Base' })).toHaveCount(0);
});

test('a stranger gets a 404 on someone else’s booking page', async ({ page }) => {
  await testSigner(page);
  await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent('/@maya_builds?book=post')}`);
  await page.getByRole('dialog').getByLabel('Brief').fill('Hi');
  await page.getByRole('dialog').getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  const url = page.url();
  await page.goto('/x/test-signin?handle=ana_ships&next=/');
  const res = await page.goto(url);
  expect(res?.status()).toBe(404);
});
