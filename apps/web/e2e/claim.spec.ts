import { test, expect, type Page } from '@playwright/test';
import { seed } from './helpers/seed';

const DEAD = '0x000000000000000000000000000000000000dEaD';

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

test('the reveal shows $180, the reach line and 180/540/300; plus on Post shows 190', async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveURL(/\/claim$/);
  await expect(page.getByText('A post from you is worth')).toBeVisible();
  await expect(page.locator('.cworth')).toHaveText('$180');
  await expect(page.getByText('38,200 people see a typical post of yours')).toBeVisible();
  const post = page.getByRole('textbox', { name: 'Post price' });
  await expect(post).toHaveValue('180');
  await expect(page.getByRole('textbox', { name: 'Video price' })).toHaveValue('540');
  await expect(page.getByRole('textbox', { name: 'Podcast or Space price' })).toHaveValue('300');
  await page.getByRole('button', { name: 'Raise Post price' }).click();
  await expect(post).toHaveValue('190');
  await page.getByRole('button', { name: 'Lower Post price' }).click();
  await page.getByRole('button', { name: 'Lower Post price' }).click();
  await expect(post).toHaveValue('170');
  await post.fill('5');
  await post.blur();
  await expect(post).toHaveValue('20');
});

test('an invalid address shows the error and stays on /claim', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Go live' }).click();
  const sheet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Get paid on Base' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Use my own wallet' }).click();
  await sheet.getByRole('textbox', { name: 'Wallet address' }).fill('0x123');
  await sheet.getByRole('button', { name: 'Next' }).click();
  await expect(sheet.getByText("That isn't a Base address.")).toBeVisible();
  await expect(page).toHaveURL(/\/claim$/);
});

test('go live with my own wallet lands on You\'re live, with the share and the card', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Raise Post price' }).click();
  await page.getByRole('button', { name: 'Go live' }).click();
  const sheet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await sheet.getByRole('button', { name: 'Use my own wallet' }).click();
  await sheet.getByRole('textbox', { name: 'Wallet address' }).fill(DEAD);
  await sheet.getByRole('button', { name: 'Next' }).click();
  await expect(sheet.getByText('Paid to 0x0000…dEaD')).toBeVisible();
  await sheet.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
  await expect(page.getByRole('heading', { name: "You're live" })).toBeVisible();
  await expect(page.getByText(/\/@maya_builds$/)).toBeVisible();
  await expect(page.locator('img.livecard')).toHaveAttribute('src', '/u/maya_builds/opengraph-image');

  const share = page.getByRole('link', { name: 'Share on' });
  const href = await share.getAttribute('href');
  expect(href).toMatch(/^https:\/\/x\.com\/intent\/post\?text=/);
  const text = new URL(href!).searchParams.get('text');
  expect(text).toMatch(/^A post from me is worth \$190, apparently\.\nhttps?:\/\/[^ ]+\/@maya_builds$/);
  await expect(page.getByRole('link', { name: 'Later' })).toHaveAttribute('href', '/home');

  // Live now: /claim goes home.
  const again = await page.request.get('/claim', { maxRedirects: 0 });
  expect(again.headers()['location']).toContain('/home');
});

test('go live with a basename: confirm shows the name, saves the resolved address', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Go live' }).click();
  const sheet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await sheet.getByRole('button', { name: 'Use my own wallet' }).click();
  await sheet.getByRole('textbox', { name: 'Wallet address or name' }).fill('nobody.base.eth');
  await sheet.getByRole('button', { name: 'Next' }).click();
  await expect(sheet.getByText("We couldn't find that name.")).toBeVisible();
  await sheet.getByRole('textbox', { name: 'Wallet address or name' }).fill('maya.base.eth');
  await sheet.getByRole('button', { name: 'Next' }).click();
  await expect(sheet.getByText('Paid to maya.base.eth')).toBeVisible();
  await sheet.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
});

test('signed in but not live, /live goes back to /claim', async ({ page }) => {
  await signIn(page, 'maya_builds', '/live');
  await expect(page).toHaveURL(/\/claim$/);
});

test('too few posts: set your prices for now, go live allowed', async ({ page }) => {
  await signIn(page, 'few_posts');
  await expect(page.getByText('We need 5 recent posts to price you. Set your prices for now.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Post price' })).toHaveValue('20');
  await expect(page.getByRole('textbox', { name: 'Video price' })).toHaveValue('60');
  await expect(page.getByRole('textbox', { name: 'Podcast or Space price' })).toHaveValue('35');
  await expect(page.getByRole('button', { name: 'Go live' })).toBeVisible();
});

test('a private account is told to go public, with no Go live', async ({ page }) => {
  await signIn(page, 'locked_acct');
  await expect(page.getByText("Your account is private, so founders can't see your posts. Make it public on X, then come back.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Go live' })).toHaveCount(0);
});

test('the share card is a 1200x630 PNG for a live creator and for anyone else', async ({ page }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Go live' }).click();
  const sheet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await sheet.getByRole('button', { name: 'Use my own wallet' }).click();
  await sheet.getByRole('textbox', { name: 'Wallet address' }).fill(DEAD);
  await sheet.getByRole('button', { name: 'Next' }).click();
  await expect(sheet.getByText('Paid to 0x0000…dEaD')).toBeVisible();
  await sheet.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);

  for (const path of ['/u/maya_builds/opengraph-image', '/u/nobody_here/opengraph-image']) {
    const res = await page.request.get(path);
    expect(res.status(), path).toBe(200);
    expect(res.headers()['content-type']).toContain('image/png');
    expect(pngSize(await res.body())).toEqual({ width: 1200, height: 630 });
  }
});
