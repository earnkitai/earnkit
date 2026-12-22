import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { seed } from './helpers/seed';
import { db, paidBooking, row, signIn } from './helpers/booking';

// The server runs with KIT_FIXTURE_X=1, KIT_FAKE_ESCROW=1 and KIT_CRON_SECRET=e2e-cron-secret (playwright.config.ts).
const SHOTS = join(__dirname, '../../../shots');
const SECRET = 'e2e-cron-secret';
const H = 3600_000;
// lib/x/fixture.ts FIXTURE_POSTS
const MAYA_LIVE = 'https://x.com/maya_builds/status/1870000000000000001'; // no link, no tag
const MAYA_MUST_HAVES = 'https://x.com/maya_builds/status/1870000000000000007'; // https://draftbase.dev and @devtom

const sweep = (page: Page, auth?: string) =>
  page.request.post('/api/sweep', { headers: auth ? { authorization: auth } : {}, failOnStatusCode: false });

/** maya pastes the must-haves post on a paid booking: live. Leaves maya on /b/<code>. */
async function goLive(page: Page, code: string, shots = false) {
  await signIn(page, 'maya_builds', `/b/${code}`);
  await expect(page.getByRole('heading', { name: '$540 is locked' })).toBeVisible();
  const must = page.getByRole('list', { name: 'Must-haves' });
  await expect(must).toContainText('https://draftbase.dev');
  await expect(must).toContainText('@devtom');
  await expect(must).toContainText('Keep it up 24 hours.');
  if (shots) {
    for (const [name, size] of [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]] as const) {
      await page.setViewportSize(size);
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(SHOTS, `v72-task6-paste-${name}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  const field = page.getByLabel('Post link');
  // A post without the must-haves is refused with one line, and nothing moves.
  await field.fill(MAYA_LIVE);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.locator('.cberr')).toHaveText('Add your link: draftbase.dev');
  expect((await row(code)).state).toBe('funded');
  await field.fill(MAYA_MUST_HAVES);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.getByRole('heading', { name: "It's live" })).toBeVisible();
  const b = await row(code);
  expect(b).toMatchObject({ state: 'live', post_id: '1870000000000000007', live_url: MAYA_MUST_HAVES });
  expect(new Date(b.flag_by).getTime() - new Date(b.live_at).getTime()).toBe(24 * H);
}

test.beforeEach(async () => {
  await seed();
});

test('funded, paste the must-haves post, live; 24h later the sweep re-reads it and pays Maya $540', async ({ page }) => {
  const code = await paidBooking(page);
  await goLive(page, code, true);

  // 24h later: the payout time has passed.
  const now = Date.now();
  await db((sql) => sql`update kit.bookings set live_at = ${new Date(now - 25 * H)}, flag_by = ${new Date(now - H)} where code = ${code}`);

  expect((await sweep(page)).status()).toBe(401);
  expect((await sweep(page, 'Bearer wrong')).status()).toBe(401);
  expect((await page.request.get('/api/sweep', { failOnStatusCode: false })).status()).toBe(405);
  const r = await sweep(page, `Bearer ${SECRET}`);
  expect(r.status()).toBe(200);
  expect(await r.json()).toMatchObject({ moved: 1 });
  const b = await row(code);
  expect(b.state).toBe('released');
  expect(b.capture_tx).toMatch(/^0x[0-9a-f]{64}$/);
  expect(b.post_rechecked_at).toBeTruthy();
  expect(b.post_gone_at).toBeNull();
  // A second run moves nothing.
  expect(await (await sweep(page, `Bearer ${SECRET}`)).json()).toMatchObject({ moved: 0 });

  await page.goto(`/b/${code}`);
  await expect(page.getByRole('heading', { name: '$540 is yours' })).toBeVisible();
  await expect(page.getByText('In your Base Account, as USDC')).toBeVisible();
  await expect(page.getByRole('link', { name: /Basescan/ })).toHaveAttribute('href', `https://sepolia.basescan.org/tx/${b.capture_tx}`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v72-task6-paid-1280.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole('heading', { name: '$540 is yours' })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v72-task6-paid-390.png') });
  await page.goto('/home');
  await expect(page.locator('.hearn')).toHaveText('$540');
});

test('the founder flags an objective miss before payout; /admin shows the reason with Release and Refund, no void-old action', async ({ page }) => {
  const code = await paidBooking(page);
  await goLive(page, code);
  await signIn(page, 'devtom', `/b/${code}`);
  await page.getByRole('button', { name: 'Flag a problem' }).click();
  const sheet = page.getByRole('dialog', { name: 'Flag a problem' });
  const reasons = sheet.getByRole('group', { name: "What's wrong?" }).getByRole('button');
  await expect(reasons).toHaveText(['Deleted', 'Missing a must-have', 'Wrong account', 'Broke a written must-have']);
  // A reason is needed.
  await sheet.getByRole('button', { name: 'Flag it' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Pick what is wrong.');
  await sheet.getByRole('button', { name: 'Missing a must-have' }).click();
  await sheet.getByLabel('Note (optional)').fill('The tag is in a reply, not the post.');
  for (const [name, size] of [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS, `v72-task6-flag-${name}.png`) });
  }
  await sheet.getByRole('button', { name: 'Flag it' }).click();
  await expect(page.getByText('You flagged a problem. EarnKit reviews it within 2 days.')).toBeVisible();
  expect(await row(code)).toMatchObject({ state: 'flagged', flag_reason: 'missing_must_have', flag_note: 'The tag is in a reply, not the post.' });

  await signIn(page, 'samokoro', '/admin');
  const item = page.getByRole('listitem').filter({ hasText: code });
  await expect(item).toContainText('Flagged');
  await expect(item).toContainText('Missing a must-have: The tag is in a reply, not the post.');
  await expect(item.getByRole('button', { name: 'Release' })).toBeVisible();
  await expect(item.getByRole('button', { name: 'Refund' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Void old payment' })).toHaveCount(0);
});

test('old /go links answer 404', async ({ page }) => {
  expect((await page.request.get('/go/abcdefghij', { failOnStatusCode: false, maxRedirects: 0 })).status()).toBe(404);
});

test('a missed booking whose waiting post expired says so', async ({ page }) => {
  const code = await paidBooking(page);
  await db(async (sql) => {
    await sql`update kit.bookings set state = 'missed', closed_at = now() where code = ${code}`;
    await sql`insert into kit.booking_events (booking_id, kind, at, data) select id, 'submission_expired', now(), '{}'::jsonb from kit.bookings where code = ${code}`;
  });
  await signIn(page, 'maya_builds', `/b/${code}`);
  await expect(page.getByRole('heading', { name: 'Refunded' })).toBeVisible();
  await expect(page.getByText("We couldn't confirm your post in time.")).toBeVisible();
});
