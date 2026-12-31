import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { seed } from './helpers/seed';
import { db, MAYA_WALLET, signIn } from './helpers/booking';

// The server runs with KIT_FIXTURE_X=1, KIT_FAKE_ESCROW=1 and KIT_OWNER_X_IDS=fx-samokoro (playwright.config.ts).
const SHOTS = join(__dirname, '../../../shots');
const SIZES = [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]] as const;
const BRIEF = 'Secret launch notes';
const LINE = 'offers @new_voice $150 for a post';
const SIGN_IN = 'Sign in with X as @new_voice to see the brief and answer';

test.describe.configure({ mode: 'serial' });

test.beforeEach(async () => {
  await seed(true);
});

/** devtom offers @new_voice $150 for a post with the secret brief, through /@new_voice. Returns the code. */
async function sendOffer(page: Page): Promise<string> {
  await signIn(page, 'devtom', '/@new_voice?book=post');
  await page.getByRole('spinbutton', { name: 'Your offer' }).fill('150');
  await page.getByRole('textbox', { name: 'Brief' }).fill(BRIEF);
  await page.getByLabel('Your email').fill('founder@example.com');
  await page.getByRole('button', { name: 'Send request' }).click();
  // The first send compiles /b/[code] in a fresh dev server.
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible();
  return new URL(page.url()).pathname.split('/').pop()!;
}

async function expectTeaser(page: Page, code: string) {
  await expect(page.getByText(LINE)).toBeVisible();
  await expect(page.getByText("Paid in USDC on Base 24h after it's live")).toBeVisible();
  await expect(page.getByText(/^By [A-Z][a-z]{2} \d{1,2}$/)).toBeVisible();
  await expect(page.getByRole('link', { name: SIGN_IN })).toHaveAttribute('href', `/x/start?next=${encodeURIComponent(`/b/${code}`)}`);
  const html = await page.content();
  expect(html).not.toContain(BRIEF);
  expect(html).not.toContain('\u2014');
  await expect(page.getByRole('button', { name: 'Accept' })).toHaveCount(0);
}

test('signed-out page has no brief text and a noindex meta; a signed-in stranger sees the same teaser; /admin lists it', async ({ page }) => {
  const code = await sendOffer(page);
  await page.context().clearCookies();
  for (const [name, size] of SIZES) {
    await page.setViewportSize(size);
    const res = await page.goto(`/b/${code}`);
    expect(res?.status()).toBe(200);
    await expect(page).toHaveURL(`/b/${code}`);
    await expectTeaser(page, code);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await page.screenshot({ path: join(SHOTS, `v73-task4-teaser-${name}.png`) });
  }

  await page.setViewportSize(SIZES[0][1]);
  await signIn(page, 'leapark', `/b/${code}`);
  await expect(page).toHaveURL(`/b/${code}`);
  await expectTeaser(page, code);

  // The owner's desk lists the open offer with its link to copy.
  await signIn(page, 'samokoro', '/admin');
  const offers = page.getByRole('list', { name: 'Open offers' });
  await expect(offers).toContainText(code);
  await expect(offers).toContainText('@devtom offers @new_voice');
  await expect(offers.getByRole('button', { name: 'Copy link' })).toHaveCount(1);
  await page.screenshot({ path: join(SHOTS, 'v73-task4-admin-1280.png') });
});

test('new_voice signs in, sees the brief, accepts with a wallet and is still not live', async ({ page }) => {
  const code = await sendOffer(page);
  await page.context().clearCookies();
  await signIn(page, 'new_voice', `/b/${code}`);
  await expect(page.getByText(BRIEF)).toBeVisible();
  await expect(page.getByText(LINE)).toHaveCount(0);
  await page.screenshot({ path: join(SHOTS, 'v73-task4-creator-1280.png') });
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByRole('dialog', { name: 'Accept' }).getByRole('button', { name: 'Accept' }).click();
  const wallet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await wallet.getByRole('button', { name: 'Use my own wallet' }).click();
  await wallet.getByLabel('Wallet address or name').fill(MAYA_WALLET);
  await wallet.getByRole('button', { name: 'Next' }).click();
  await wallet.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Waiting for/ })).toBeVisible();
  const more = page.getByRole('link', { name: 'Set your prices and get more offers.' });
  await expect(more).toBeVisible();
  await expect(more).toHaveAttribute('href', '/claim');
  await page.screenshot({ path: join(SHOTS, 'v73-task4-accepted-1280.png') });
  const [b] = await db((sql) => sql`select state, receiver from kit.bookings where code = ${code}`);
  expect(b.state).toBe('accepted');
  expect(b.receiver).toBe(MAYA_WALLET);
  const [c] = await db((sql) => sql`select live, payout_address from kit.creators where handle_lc = 'new_voice'`);
  expect(c.live).toBe(false);
  expect(c.payout_address).toBe(MAYA_WALLET);
});

test('after devtom withdraws, signed out sees This offer has ended', async ({ page }) => {
  const code = await sendOffer(page);
  await page.getByRole('button', { name: 'Withdraw' }).click();
  await expect(page.getByRole('heading', { name: 'Closed' })).toBeVisible();
  await page.context().clearCookies();
  await page.setViewportSize(SIZES[1][1]);
  await page.goto(`/b/${code}`);
  await expect(page.getByRole('heading', { name: 'This offer has ended' })).toBeVisible();
  expect(await page.content()).not.toContain(BRIEF);
  await page.screenshot({ path: join(SHOTS, 'v73-task4-ended-390.png') });
});

test('a booking with no public view still sends signed-out visitors to sign-in', async ({ page }) => {
  const res = await page.request.get('/b/aaaaaaaaaa', { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers()['location']).toContain(`/x/start?next=${encodeURIComponent('/b/aaaaaaaaaa')}`);
});
