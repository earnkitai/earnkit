import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { seed, spendFreeBooking } from './helpers/seed';
import { db, MAYA_WALLET, PAYER, row, signIn } from './helpers/booking';

// v7.4: a quote post is booked for one of the founder's own posts, and the post check wants a quote of that post.
const SHOTS = join(__dirname, '../../../shots');
const TARGET = 'https://x.com/devtom/status/1870000000000000002'; // lib/x/fixture.ts tomPost
const QUOTE = 'https://x.com/maya_builds/status/1870000000000000006'; // mayaQuote, of tomPost
const BRIEF = 'Say what you would launch with Draftbase.';
const MISSING = 'Paste the link to the post you want them to quote.';

test.beforeEach(async () => {
  await seed();
});

test('quote post: book with a target, accept, pay, paste the quote, live', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const shot = (n: string) => page.screenshot({ path: join(SHOTS, `v74-${n}-1280.png`), animations: 'disabled' });
  await spendFreeBooking('devtom');
  await signIn(page, 'maya_builds', '/');
  await db((sql) => sql`update kit.creators set live = true, price_post = 180, price_video = 540, price_quote = 90, payout_address = ${MAYA_WALLET}, payout_via = 'base' where handle_lc = 'maya_builds'`);
  await page.addInitScript((address) => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
  }, PAYER);

  // 1. The Post form has no target. The Quote post form asks for it, above the brief, and refuses without it.
  await signIn(page, 'devtom', '/@maya_builds?book=post');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('textbox', { name: 'Brief' })).toBeVisible();
  await expect(sheet.getByLabel('Post to quote')).toHaveCount(0);
  await sheet.getByRole('tab', { name: 'Quote post' }).click();
  await expect(sheet.getByRole('spinbutton', { name: 'Offer' })).toHaveValue('90');
  await expect(sheet.getByRole('tab')).toHaveText(['Post', 'Video', 'Quote post']);
  await sheet.getByRole('textbox', { name: 'Brief' }).fill(BRIEF);
  const target = sheet.getByLabel('Post to quote');
  await target.fill(TARGET);
  await shot('request-quote');
  await target.fill('');
  await sheet.getByLabel('Your email').fill('founder@example.com');
  await sheet.getByRole('button', { name: 'Send request' }).click();
  await expect(sheet.getByRole('alert')).toHaveText(MISSING);
  await expect(target).toBeFocused();
  // A link that is not a post is refused by the server with the same line.
  await target.fill('https://x.com/devtom');
  await sheet.getByLabel('Your email').fill('founder@example.com');
  await sheet.getByRole('button', { name: 'Send request' }).click();
  await expect(sheet.getByRole('alert')).toHaveText(MISSING);
  await target.fill(TARGET);
  await sheet.getByLabel('Your email').fill('founder@example.com');
  await sheet.getByRole('button', { name: 'Send request' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/, { timeout: 20_000 });
  const code = new URL(page.url()).pathname.split('/').pop()!;
  expect(await row(code)).toMatchObject({ state: 'requested', format: 'quote', price_cents: 9000, target_url: TARGET, target_post_id: '1870000000000000002' });

  // The founder sees the post it is for.
  const link = page.getByRole('link', { name: 'x.com/devtom/status/1870000000000000002' });
  await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible();
  await expect(link).toHaveAttribute('href', TARGET);
  await shot('founder-requested');

  // 2. Maya sees the post with the brief, and accepts.
  await signIn(page, 'maya_builds', `/b/${code}`);
  await expect(page.getByText(/^Quote post · by /)).toBeVisible();
  await expect(link).toHaveAttribute('href', TARGET);
  await shot('creator-booking');
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByRole('dialog', { name: 'Accept' }).getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByRole('heading', { name: /Waiting for/ })).toBeVisible();

  // 3. Tom pays $99 ($90 plus the $9 fee).
  await signIn(page, 'devtom', `/b/${code}`);
  await expect(link).toBeVisible();
  await page.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page.getByRole('heading', { name: '$99 locked on Base' })).toBeVisible();
  await expect(link).toBeVisible();

  // 4. Her quote of that post goes live. (Refusals are in post-check.test.ts: pastes are limited to 10 an hour here.)
  await signIn(page, 'maya_builds', `/b/${code}`);
  await expect(link).toBeVisible();
  await shot('creator-locked');
  await page.getByLabel('Post link').fill(QUOTE);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.getByRole('heading', { name: "It's live" })).toBeVisible();
  expect((await row(code)).state).toBe('live');
  await expect(link).toBeVisible();
  await shot('creator-live');

  // 5. Tom sees it too, and flags; both still see it.
  await signIn(page, 'devtom', `/b/${code}`);
  await expect(page.getByRole('heading', { name: 'Quote post by Maya Chen' })).toBeVisible();
  await expect(link).toBeVisible();
  await shot('founder-live');
  await db((sql) => sql`update kit.bookings set state = 'flagged' where code = ${code}`);
  await page.reload();
  await expect(page.getByText('You flagged a problem.')).toBeVisible();
  await expect(link).toBeVisible();
  await signIn(page, 'maya_builds', `/b/${code}`);
  await expect(page.getByText(/flagged a problem/)).toBeVisible();
  await expect(link).toBeVisible();
});

test('the creator page lists Quote post with its price and no Reply; ?book=reply opens nothing', async ({ page }) => {
  for (const [name, size] of [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]] as const) {
    await page.setViewportSize(size);
    await page.goto('/@maya_builds');
    const offer = page.locator('.offers .of', { hasText: 'A quote of your post, with their take' });
    await expect(offer.locator('.oft')).toContainText('Quote post');
    await expect(offer.locator('.ofp')).toHaveText('$90');
    await expect(page.getByText('Reply')).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, `v74-creator-${name}.png`), animations: 'disabled' });
  }
  await page.goto('/@maya_builds?book=reply');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('home: the quote price goes down to $10 and refuses $9; the formats are on without Reply', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await signIn(page, 'maya_builds', '/claim');
  await page.getByRole('textbox', { name: 'Post price', exact: true }).fill('180');
  await page.getByRole('textbox', { name: 'Quote post price' }).fill('90');
  await page.getByLabel('Where should we tell you about bookings?').fill('maya@example.com');
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page).toHaveURL(/\/live$/);
  await page.goto('/home');
  await expect(page.getByText('Quote post $90')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Quote post', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit prices' }).click();
  const price = page.getByRole('textbox', { name: 'Quote post price' });
  await price.fill('15');
  await price.blur();
  await page.getByRole('button', { name: 'Lower Quote post price' }).click();
  await expect(price).toHaveValue('10');
  await expect(page.getByRole('button', { name: 'Lower Quote post price' })).toBeDisabled();
  await price.fill('9');
  await price.blur();
  await expect(price).toHaveValue('10');
  await page.screenshot({ path: join(SHOTS, 'v74-home-prices-1280.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Save prices' }).click();
  await expect(page.getByText('Quote post $10')).toBeVisible();
  await page.screenshot({ path: join(SHOTS, 'v74-home-1280.png'), animations: 'disabled', fullPage: true });
  await page.reload();
  await expect(page.getByText('Quote post $10')).toBeVisible();
  expect(await db((sql) => sql`select price_post, price_quote, price_reply from kit.creators where handle_lc = 'maya_builds'`)).toEqual([{ price_post: 180, price_quote: 10, price_reply: null }]);
});

test('no quote price set: half the post price on the page, at home and in the sheet, and that is what is charged', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await spendFreeBooking('devtom');
  await signIn(page, 'maya_builds', '/');
  await db((sql) => sql`update kit.creators set live = true, price_post = 100, price_quote = null, payout_address = ${MAYA_WALLET}, payout_via = 'base' where handle_lc = 'maya_builds'`);
  await page.goto('/home');
  await expect(page.getByText('Quote post $50')).toBeVisible();
  await signIn(page, 'devtom', '/@maya_builds');
  await expect(page.locator('.offers .of', { hasText: 'A quote of your post' }).locator('.ofp')).toHaveText('$50');
  await page.goto('/@maya_builds?book=quote');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('spinbutton', { name: 'Offer' })).toHaveValue('50');
  await sheet.getByRole('textbox', { name: 'Brief' }).fill(BRIEF);
  await sheet.getByLabel('Post to quote').fill(TARGET);
  await sheet.getByLabel('Your email').fill('founder@example.com');
  await sheet.getByRole('button', { name: 'Send request' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/, { timeout: 20_000 });
  const code = new URL(page.url()).pathname.split('/').pop()!;
  await signIn(page, 'maya_builds', `/b/${code}`);
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByRole('dialog', { name: 'Accept' }).getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByRole('heading', { name: /Waiting for .* to pay \$50/ })).toBeVisible();
  await signIn(page, 'devtom', `/b/${code}`);
  await expect(page.getByText('$55').first()).toBeVisible();
});
