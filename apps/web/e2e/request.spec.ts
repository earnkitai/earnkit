import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed, spendFreeBooking } from './helpers/seed';

const SHOTS = join(__dirname, '../../../shots');

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}

test.beforeEach(async () => {
  await seed();
  await db((sql) => sql`update kit.creators set price_video = 540 where handle_lc = 'maya_builds'`);
});

const signIn = (page: import('@playwright/test').Page, who: string, next = '/@maya_builds?book=video') =>
  page.goto(`/x/test-signin?handle=${who}&next=${encodeURIComponent(next)}`);

for (const [name, size] of [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]] as const) {
  test(`devtom sends a request with both must-haves (${name})`, async ({ page }) => {
    await page.setViewportSize(size);
    await signIn(page, 'devtom');
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByLabel('Offer')).toHaveValue('540');
    await expect(sheet.getByText('First booking, no fee.')).toBeVisible();
    await expect(sheet.getByText('only if @maya_builds says yes.')).toBeVisible();
    await sheet.getByRole('textbox', { name: 'Brief' }).fill('Show the new Draftbase dashboard');
    await sheet.getByLabel('Includes my link').check();
    await sheet.getByLabel('Your link').fill('https://draftbase.com/launch');
    await sheet.getByLabel('Tags @handle').check();
    await expect(sheet.getByLabel('Handle to tag')).toHaveValue('@devtom');
    await expect(sheet.getByLabel('Stays up')).toBeDisabled();
    await page.screenshot({ path: join(SHOTS, `v72-task3-sheet-${name}.png`) });
    await sheet.getByLabel('Your email').fill('founder@example.com');
    await sheet.getByRole('button', { name: 'Send request' }).click();
    await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
    await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible();
    await expect(page.getByText(/@maya_builds answers by /)).toBeVisible();
    await page.screenshot({ path: join(SHOTS, `v72-task3-sent-${name}.png`) });
    const [row] = await db((sql) => sql`select state, link, must_tag, price_cents, payment_info from kit.bookings`);
    expect(row.state).toBe('requested');
    expect(row.link).toBe('https://draftbase.com/launch');
    expect(row.must_tag).toBe('devtom');
    expect(row.price_cents).toBe(54000);
    expect(row.payment_info).toBeNull();
  });
}

test('a 500-follower founder on a min-1000 creator sees the rule line and no Send button', async ({ page }) => {
  await db((sql) => sql`update kit.creators set request_rule = 'min_followers', request_min_followers = 1000 where handle_lc = 'maya_builds'`);
  await signIn(page, 'small_founder');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('@maya_builds takes requests from accounts with 1,000+ followers.')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Send request' })).toHaveCount(0);
  await page.screenshot({ path: join(SHOTS, 'v72-task3-rule-1280.png') });
});

test('a creator with "I don\'t do: crypto" shows the box', async ({ page }) => {
  await db((sql) => sql`update kit.creators set wont_do = 'crypto' where handle_lc = 'maya_builds'`);
  await signIn(page, 'devtom');
  await expect(page.getByRole('dialog').getByText("I don't do:")).toBeVisible();
  await expect(page.getByRole('dialog').getByText('crypto')).toBeVisible();
});

test('signed out: Continue with X, no form', async ({ page }) => {
  await page.goto('/@maya_builds?book=video');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('link', { name: 'Continue with X' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Send request' })).toHaveCount(0);
});

test('lock it on yes: devtom locks his request to maya_builds; her yes funds it with no Pay step', async ({ page }) => {
  const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  // Make sure both people exist, then: maya is live with a saved wallet, devtom's free first booking is used.
  await signIn(page, 'maya_builds', '/');
  await signIn(page, 'devtom', '/');
  await spendFreeBooking('devtom');
  await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', payout_via = 'base' where handle_lc = 'maya_builds'`);
  await page.addInitScript((address) => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
  }, PAYER);

  await signIn(page, 'devtom');
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: 'Brief' }).fill('Show the new Draftbase dashboard');
  await expect(sheet.locator('.bkmoney')).toContainText('You pay $594 only if @maya_builds says yes.');
  await sheet.getByLabel('Lock it the moment they say yes. No money moves until then.').check();
  await page.screenshot({ path: join(SHOTS, 'v73-task6-lock-sheet-1280.png') });
  await sheet.getByLabel('Your email').fill('founder@example.com');
  await sheet.getByRole('button', { name: 'Send request' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible();
  await expect(page.getByText('Locks on yes: $594')).toBeVisible();
  await page.screenshot({ path: join(SHOTS, 'v73-task6-locks-on-yes-1280.png') });
  const code = page.url().split('/b/')[1];
  const [sent] = await db((sql) => sql`select state, payment_info, lock from kit.bookings where code = ${code}`);
  expect(sent.state).toBe('requested');
  expect(sent.payment_info).toBeNull();
  expect(sent.lock.payer).toBe(PAYER);
  expect(sent.lock.totalCents).toBe(59400);

  // maya says yes with her saved wallet: the lock funds it at once.
  await signIn(page, 'maya_builds', `/b/${code}`);
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByRole('dialog', { name: 'Accept' }).getByRole('button', { name: 'Accept' }).click();
  await expect.poll(async () => (await db((sql) => sql`select state from kit.bookings where code = ${code}`))[0].state).toBe('funded');

  await signIn(page, 'devtom', `/b/${code}`);
  await expect(page.getByRole('heading', { name: '$594 locked on Base' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pay on Base' })).toHaveCount(0);
  await page.screenshot({ path: join(SHOTS, 'v73-task6-locked-1280.png') });
});

test('lock it on yes: a cancelled sign still sends the request, not locked', async ({ page }) => {
  await signIn(page, 'maya_builds', '/');
  await signIn(page, 'devtom', '/');
  await db((sql) => sql`update kit.creators set live = true, price_post = 180, price_video = 540, payout_address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' where handle_lc = 'maya_builds'`);
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = {
      address: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      signTypedData: async () => {
        throw Object.assign(new Error('User rejected'), { code: 4001 });
      },
    };
  });
  await signIn(page, 'devtom');
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('textbox', { name: 'Brief' }).fill('Show the new Draftbase dashboard');
  await sheet.getByLabel('Lock it the moment they say yes. No money moves until then.').check();
  await sheet.getByLabel('Your email').fill('founder@example.com');
  await sheet.getByRole('button', { name: 'Send request' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}\?lock=no$/);
  await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible();
  await expect(page.getByText('Not locked. You pay after the yes.')).toBeVisible();
  const [r] = await db((sql) => sql`select state, lock from kit.bookings`);
  expect(r.state).toBe('requested');
  expect(r.lock?.signature ?? null).toBeNull();
});

test('no lock tick for a creator with no saved wallet', async ({ page }) => {
  await db((sql) => sql`update kit.creators set payout_address = null where handle_lc = 'maya_builds'`);
  await signIn(page, 'devtom');
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Send request' })).toBeVisible();
  await expect(page.getByText('Lock it the moment they say yes.', { exact: false })).toHaveCount(0);
});
