import { test, expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { seed } from './helpers/seed';

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}


// Fresh database before each test: maya_builds is not live until she goes live here.
test.beforeEach(async () => {
  await seed(false);
});

async function signIn(page: Page, handle = 'maya_builds', next = '/claim') {
  await page.goto(`/x/test-signin?handle=${handle}&next=${next}`);
}

function pngSize(buf: Buffer) {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test('signed out /claim goes to X sign-in', async ({ page }) => {
  const res = await page.request.get('/claim', { maxRedirects: 0 });
  expect(res.status()).toBeGreaterThanOrEqual(300);
  expect(res.headers()['location']).toContain('/x/start?next=/claim');
});

test('the prices start empty, with the views but no price of ours; the steppers and the floor work', async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveURL(/\/claim$/);
  await expect(page.getByRole('heading', { name: 'Set your prices' })).toBeVisible();
  await expect(page.getByText('38,200 people see a typical post of yours')).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/worth|\$\d/i);
  const post = page.getByRole('textbox', { name: 'Post price', exact: true });
  for (const name of ['Post price', 'Video price', 'Quote post price', 'Podcast or Space price']) {
    await expect(page.getByRole('textbox', { name, exact: true })).toHaveValue('');
  }
  await expect(page.getByRole('button', { name: 'Lower Post price' })).toBeDisabled();
  await post.fill('180');
  await post.blur();
  await page.getByRole('button', { name: 'Raise Post price' }).click();
  await expect(post).toHaveValue('190');
  await page.getByRole('button', { name: 'Lower Post price' }).click();
  await page.getByRole('button', { name: 'Lower Post price' }).click();
  await expect(post).toHaveValue('170');
  await post.fill('5');
  await post.blur();
  await expect(post).toHaveValue('20');
  await post.fill('');
  await post.blur();
  await expect(post).toHaveValue('');
});

test('Go live needs the post price', async ({ page }) => {
  await signIn(page);
  await page.getByRole('textbox', { name: 'Video price' }).fill('400');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page.locator('main').getByRole('alert')).toHaveText('Set your price for a post first.');
  // Setting it clears the message.
  await page.getByRole('button', { name: 'Raise Post price' }).click();
  await expect(page.locator('main').getByRole('alert')).toHaveText('');
  await expect(page).toHaveURL(/\/claim$/);
  const row = await db(async (sql) => (await sql`select live from kit.creators where handle_lc = 'maya_builds'`)[0]);
  expect(row.live).toBe(false);
});

test('a format left blank is off: not on the page, "not set" at home, and needs a price to turn on', async ({ page }) => {
  await signIn(page);
  await page.getByRole('textbox', { name: 'Post price', exact: true }).fill('275');
  await page.getByRole('textbox', { name: 'Podcast or Space price' }).fill('400');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
  await page.goto('/@maya_builds');
  await expect(page.locator('.offers .ofp')).toHaveText(['$275', '$400']);
  await page.goto('/home');
  await expect(page.getByText('Post $275')).toBeVisible();
  await expect(page.getByText('Video not set')).toBeVisible();
  const video = page.getByRole('button', { name: 'Video', exact: true });
  await expect(video).toHaveAttribute('aria-pressed', 'false');
  await video.click();
  await expect(page.getByText('Set your price for a video first.')).toBeVisible();
  await expect(video).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Edit prices' }).click();
  await page.getByRole('textbox', { name: 'Video price' }).fill('800');
  // A price cleared here keeps the saved one.
  await page.getByRole('textbox', { name: 'Post price', exact: true }).fill('');
  await page.getByRole('button', { name: 'Save prices' }).click();
  await expect(page.getByText('Video $800')).toBeVisible();
  await expect(page.getByText('Post $275')).toBeVisible();
  await video.click();
  await expect(video).toHaveAttribute('aria-pressed', 'true');
  await page.waitForLoadState('networkidle');
  await page.goto('/@maya_builds');
  await expect(page.locator('.offers .ofp')).toHaveText(['$275', '$800', '$400']);
});

test('go live needs no wallet: prices then Go live lands on You\'re live, with no share step and no price', async ({ page }) => {
  await signIn(page);
  await page.getByRole('textbox', { name: 'Post price', exact: true }).fill('190');
  await page.getByRole('textbox', { name: 'Video price' }).fill('500');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/live$/);
  await expect(page.getByRole('heading', { name: "You're live" })).toBeVisible();
  await expect(page.getByText(/\/@maya_builds$/)).toBeVisible();
  // v7.4.1: nothing to share at go-live, and no price shown back as a card.
  await expect(page.locator('img.livecard')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Share on' })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('$');
  await expect(page.getByRole('link', { name: 'Go to your page' })).toHaveAttribute('href', '/home');
  await expect(page.getByRole('link', { name: 'See what founders see' })).toHaveAttribute('href', '/@maya_builds');

  const row = await db(async (sql) => (await sql`select live, payout_address, price_post, formats_on, request_rule from kit.creators where handle_lc = 'maya_builds'`)[0]);
  expect(row).toEqual({ live: true, payout_address: null, price_post: 190, formats_on: ['post', 'video'], request_rule: 'anyone' });

  // Live now: /claim goes home.
  const again = await page.request.get('/claim', { maxRedirects: 0 });
  expect(again.headers()['location']).toContain('/home');
});

test('signed in but not live, /live goes back to /claim', async ({ page }) => {
  await signIn(page, 'maya_builds', '/live');
  await expect(page).toHaveURL(/\/claim$/);
});

test('too few posts: the prices are empty and going live is allowed', async ({ page }) => {
  await signIn(page, 'few_posts');
  await expect(page.getByText('Your views show on your page once you have 5 recent posts.')).toBeVisible();
  const post = page.getByRole('textbox', { name: 'Post price', exact: true });
  await expect(post).toHaveValue('');
  await post.fill('250');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
  await page.goto('/@few_posts');
  await expect(page.locator('.offers .ofp')).toHaveText(['$250']);
});

test('a private account is told to go public, with no Go live', async ({ page }) => {
  await signIn(page, 'locked_acct');
  await expect(page.getByText("Your account is private, so founders can't see your posts. Make it public on X, then come back.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Go live' })).toHaveCount(0);
});

test('the share card is a 1200x630 PNG for a live creator and for anyone else', async ({ page }) => {
  await signIn(page);
  await page.getByRole('textbox', { name: 'Post price', exact: true }).fill('180');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);

  for (const path of ['/u/maya_builds/opengraph-image', '/u/nobody_here/opengraph-image']) {
    const res = await page.request.get(path);
    expect(res.status(), path).toBe(200);
    expect(res.headers()['content-type']).toContain('image/png');
    expect(pngSize(await res.body())).toEqual({ width: 1200, height: 630 });
  }
});

test('typed on a slow phone before the page is interactive: every price survives and goes live', async ({ page }) => {
  await signIn(page, 'maya_builds', '/privacy');
  // The page is there, its scripts are not: what a slow connection looks like.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(/\/_next\/static\/.*\.js/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/claim', { waitUntil: 'commit' });
  const post = page.getByRole('textbox', { name: 'Post price', exact: true });
  const video = page.getByRole('textbox', { name: 'Video price' });
  const raise = page.getByRole('button', { name: 'Raise Video price' });
  await post.fill('275');
  await video.fill('400');
  // React marks the nodes it has taken over: none yet, so this really was typed first.
  const taken = () => post.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps')));
  expect(await taken()).toBe(false);
  release();
  await expect.poll(taken).toBe(true);
  await expect(post).toHaveValue('275');
  // Still being typed in: the caret's box is left alone.
  await expect(video).toBeFocused();
  await expect(video).toHaveValue('400');
  await raise.click();
  await expect(video).toHaveValue('410');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
  const row = await db(async (sql) => (await sql`select price_post, price_video, formats_on from kit.creators where handle_lc = 'maya_builds'`)[0]);
  expect({ ...row }).toEqual({ price_post: 275, price_video: 410, formats_on: ['post', 'video'] });
});
