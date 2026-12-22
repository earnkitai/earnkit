import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed } from './helpers/seed';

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
