import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { seed } from './helpers/seed';
import { paidBooking, row, signIn } from './helpers/booking';

// The server runs with KIT_FIXTURE_X=1 and KIT_FAKE_ESCROW=1 (playwright.config.ts).
// v7.2: the creator answers a request before any money (request-answer.spec.ts); this covers the post after the payment.
const SHOTS = join(__dirname, '../../../shots');
// lib/x/fixture.ts FIXTURE_POSTS
const MAYA_LIVE = 'https://x.com/maya_builds/status/1870000000000000001';
const TOM_POST = 'https://x.com/devtom/status/1870000000000000002';
const MAYA_REPOST = 'https://x.com/maya_builds/status/1870000000000000004';
const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

test.beforeEach(async () => {
  await seed();
});

test('maya_builds: paid, paste a post, live (a booking with no must-haves)', async ({ page }) => {
  const code = await paidBooking(page, { link: null, tag: null });
  await signIn(page, 'maya_builds', `/b/${code}`);
  const due = new Date((await row(code)).due_at);
  await expect(page.getByRole('heading', { name: '$540 is locked' })).toBeVisible();
  await expect(page.getByText(`by ${day(due)}`)).toBeVisible();
  await expect(page.getByText('Turn on Paid partnership when you post on X.')).toBeVisible();
  // No link or tag asked for: only the stays-up reminder.
  await expect(page.getByRole('list', { name: 'Must-haves' }).getByRole('listitem')).toHaveCount(1);
  const field = page.getByLabel('Post link');

  // Someone else's post, a repost and a non-X link are refused with one line, and nothing moves.
  await field.fill(TOM_POST);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.locator('.cberr')).toHaveText("That post isn't from @maya_builds.");
  await field.fill(MAYA_REPOST);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.locator('.cberr')).toHaveText("Post it yourself. Reposts don't count.");
  await field.fill('https://example.com/nope');
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.locator('.cberr')).toHaveText('Paste a link to your post on X.');
  expect((await row(code)).state).toBe('funded');
  // Two X reads so far (wrong author, repost); the non-X link cost nothing.
  expect((await row(code)).post_checks).toBe(2);

  await field.fill(MAYA_LIVE);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.getByRole('heading', { name: "It's live" })).toBeVisible();
  await expect(page.getByRole('link', { name: 'See your post' })).toHaveAttribute('href', MAYA_LIVE);
  await expect(page.getByText(/^\$540 comes to you on [A-Z][a-z]{2} \d{1,2}\. Keep the post up until then\.$/)).toBeVisible();
  const b = await row(code);
  expect(b).toMatchObject({ state: 'live', post_id: '1870000000000000001', live_url: MAYA_LIVE, impressions: 1200 });
  expect(b.flag_by).toBeTruthy();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'v72-task6-live.png') });
});

test('a stranger gets a 404, and so does an unknown code', async ({ page }) => {
  const code = await paidBooking(page);
  await signIn(page, 'ana_ships', '/');
  expect((await page.goto(`/b/${code}`))?.status()).toBe(404);
  expect((await page.goto('/b/aaaaaaaaaa'))?.status()).toBe(404);
});
