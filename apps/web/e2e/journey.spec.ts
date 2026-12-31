import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { E2E_CHAIN_ID, seed, spendFreeBooking } from './helpers/seed';

// The whole money journey, start to finish, on the fake escrow and fixture X (playwright.config.ts).
// No real mail can go out: with the fakes on, every notification row records email_error 'no key'.
// KIT_NOW_OFFSET_MS moves the server's clock, but a running server's env cannot change, so the clock
// "passes" here by moving the booking's own times back (as payout.spec.ts does). The offset itself, and
// that production ignores it, is covered by lib/clock.test.ts.
const SHOTS = join(__dirname, '../../../shots');
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const SECRET = 'e2e-cron-secret';
const MAYA_MUST_HAVES = 'https://x.com/maya_builds/status/1870000000000000007'; // https://draftbase.dev and @devtom (lib/x/fixture.ts)
const NEW_VOICE_POST = 'https://x.com/new_voice/status/1870000000000000008'; // lib/x/fixture.ts newVoiceLive
const BRIEF = 'Show how Draftbase turns a messy idea into a launch post in one minute.';
const signIn = (page: Page, who: string, next: string) => page.goto(`/x/test-signin?handle=${who}&next=${encodeURIComponent(next)}`);
const H = 3600_000;

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}
const row = (code: string) => db(async (sql) => (await sql`select * from kit.bookings where code = ${code}`)[0]);

test.beforeEach(async () => {
  await seed();
  // Tom's first booking would be free; this journey checks the 10% fee.
  await spendFreeBooking('devtom');
});

for (const [label, size] of [['desktop', { width: 1280, height: 800 }], ['phone 390', { width: 390, height: 844 }]] as const) {
  test(`journey (${label}): request, counter, take it, pay, live, 24h, paid`, async ({ page }) => {
    await page.setViewportSize(size);
    const tag = label === 'phone 390' ? '390' : '1280';
    const shot = (n: string) => page.screenshot({ path: join(SHOTS, `v72-task8-${n}-${tag}.png`), animations: 'disabled' });

    // Maya is live at $540 with a payout wallet and an email; Tom (devtom) is signed in.
    await signIn(page, 'maya_builds', '/');
    await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET}, payout_via = 'base', email = 'maya@example.com' where handle_lc = 'maya_builds'`);
    await signIn(page, 'devtom', '/');
    await db((sql) => sql`update kit.creators set email = 'tom@example.com' where handle_lc = 'devtom'`);
    await page.addInitScript((address) => {
      (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
    }, PAYER);

    // 1. Tom requests the Video with his link and a tag. Nothing is charged.
    await signIn(page, 'devtom', '/@maya_builds?book=video');
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('textbox', { name: 'Brief' }).fill(BRIEF);
    await sheet.getByLabel('Includes my link').check();
    await sheet.getByLabel('Your link').fill('https://draftbase.dev');
    await sheet.getByLabel('Tags @handle').check();
    await sheet.getByLabel('Your email').fill('founder@example.com');
    await sheet.getByRole('button', { name: 'Send request' }).click();
    await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
    await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible();
    const code = page.url().split('/b/')[1];
    expect(await row(code)).toMatchObject({ state: 'requested', price_cents: 54000, payment_info: null });
    await shot('requested');

    // 2. Maya counters $450.
    await signIn(page, 'maya_builds', `/b/${code}`);
    await page.getByRole('button', { name: 'Counter' }).click();
    const counter = page.getByRole('dialog', { name: 'Counter' });
    await counter.getByRole('spinbutton', { name: 'Price' }).fill('450');
    await counter.getByLabel('Note').fill('A shorter cut, so a lower price.');
    await counter.getByRole('button', { name: /Send to/ }).click();
    await expect(page.getByRole('heading', { name: /Waiting for Tom Reyes/ })).toBeVisible();
    expect((await row(code)).state).toBe('countered');
    await shot('countered');

    // 3. Tom takes it: Maya's yes, receiver fixed, nothing held yet.
    await signIn(page, 'devtom', `/b/${code}`);
    await expect(page.getByRole('heading', { name: /suggests \$450/ })).toBeVisible();
    await page.getByRole('button', { name: 'Take it' }).click();
    await expect(page.getByRole('heading', { name: '@maya_builds said yes.' })).toBeVisible();
    expect(await row(code)).toMatchObject({ state: 'accepted', price_cents: 45000, receiver: MAYA_WALLET, payment_info: null });
    await shot('accepted');

    // 4. Tom pays $495 ($450 plus the $45 fee).
    await expect(page.locator('.fprows')).toContainText('Fee$45');
    await page.getByRole('button', { name: 'Pay on Base' }).click();
    await expect(page.getByRole('heading', { name: '$495 locked on Base' })).toBeVisible();
    expect(await row(code)).toMatchObject({ state: 'funded', price_cents: 45000, fee_cents: 4500, total_cents: 49500, fee_waived: false });
    await shot('locked');

    // 5. Maya pastes the post with both must-haves; it goes live.
    await signIn(page, 'maya_builds', `/b/${code}`);
    await page.getByLabel('Post link').fill(MAYA_MUST_HAVES);
    await page.getByRole('button', { name: "Done, it's live" }).click();
    await expect(page.getByRole('heading', { name: "It's live" })).toBeVisible();
    expect((await row(code)).state).toBe('live');
    await shot('live');

    // 6. The flag_by time passes. The sweep re-reads the post and captures: Maya gets $450, EarnKit the $45 fee.
    const t = Date.now();
    await db(
      (sql) => sql`update kit.bookings set accepted_at = ${new Date(t - 60 * H)}, live_at = ${new Date(t - 50 * H)}, posted_at = ${new Date(t - 50 * H)}, flag_by = ${new Date(t - 2 * H)} where code = ${code}`,
    );
    const r = await page.request.post('/api/sweep', { headers: { authorization: `Bearer ${SECRET}` } });
    expect(r.status()).toBe(200);
    expect(await r.json()).toMatchObject({ moved: 1 });
    const paid = await row(code);
    expect(paid.state).toBe('released');
    expect(paid.capture_tx).toMatch(/^0x[0-9a-f]{64}$/);
    const [cap] = await db((sql) => sql`select call from kit.operator_txs where op = 'capture' and ${paid.capture_tx} = any(hashes)`);
    expect(cap.call.args.slice(1, 3).map((a: { $n: string }) => a.$n)).toEqual(['495000000', '45000000']);

    // 7. Maya sees Earned $450 and the paid page.
    await page.goto('/home');
    await expect(page.locator('.hearn')).toHaveText('$450');
    await page.goto(`/b/${code}`);
    await expect(page.getByRole('heading', { name: '$450 is yours' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Basescan/ })).toHaveAttribute('href', new RegExp(paid.capture_tx));
    await shot('paid-maya');

    // 8. Tom's bookings list shows Paid.
    await signIn(page, 'devtom', '/bookings');
    await expect(page.getByRole('list', { name: 'Your requests' }).getByText(/^Paid/).first()).toBeVisible();
    await shot('bookings-founder');

    // 9. Bell rows: requested, countered, accepted, locked, then live (founder) and paid (both people). Nothing was mailed.
    const kinds = await db((sql) => sql`select kind, email_error, emailed_at from kit.notifications where booking_code = ${code} order by id`);
    expect(kinds.map((n) => n.kind)).toEqual(['requested', 'countered', 'accepted', 'locked', 'live', 'paid', 'paid']);
    for (const n of kinds) {
      expect(n.emailed_at).toBeNull();
      expect(n.email_error).toBe('no key');
    }
    await signIn(page, 'maya_builds', '/home');
    await page.getByRole('button', { name: 'Notifications' }).click();
    await shot('bell');
  });
}

test('a yes that is never paid closes after the 48h window: nothing charged, no escrow call', async ({ page }) => {
  await signIn(page, 'maya_builds', '/');
  await signIn(page, 'devtom', '/');
  const t = Date.now();
  await db(async (sql) => {
    await sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET}, payout_via = 'base' where handle_lc = 'maya_builds'`;
    await sql`
      insert into kit.bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, state, receiver, accepted_at, due_at, reply_by, created_at, updated_at)
      select ${E2E_CHAIN_ID}, 'nopay22222', c.id, f.id, 'video', ${BRIEF}, 54000, 5400, 59400, 'accepted', ${MAYA_WALLET},
        ${new Date(t - 50 * H)}, ${new Date(t + 5 * 24 * H)}, ${new Date(t - H)}, ${new Date(t - 52 * H)}, now()
      from kit.creators c, kit.creators f where c.handle_lc = 'maya_builds' and f.x_user_id = 'fx-devtom'`;
  });
  const before = await db((sql) => sql`select count(*)::int as n from kit.operator_txs`);
  const r = await page.request.post('/api/sweep', { headers: { authorization: `Bearer ${SECRET}` } });
  expect(r.status()).toBe(200);
  const b = await row('nopay22222');
  expect(b.state).toBe('lapsed');
  expect(b.payment_info).toBeNull();
  expect(await db((sql) => sql`select count(*)::int as n from kit.operator_txs`)).toEqual(before);
  await signIn(page, 'devtom', '/b/nopay22222');
  await expect(page.getByRole('heading', { name: 'Closed' })).toBeVisible();
  await expect(page.getByText("It wasn't paid in time. Nothing was charged.")).toBeVisible();
});

test('offer to someone not on EarnKit: offer, sign in, accept with a wallet, pay, post, paid, public receipt', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = (n: string) => page.screenshot({ path: join(SHOTS, `v73-task7-${n}-1280.png`), animations: 'disabled' });
  await page.addInitScript((address) => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
  }, PAYER);

  // 1. devtom finds new_voice from /creators and offers $150 for a post. new_voice is not on EarnKit.
  await signIn(page, 'devtom', '/creators');
  await page.getByRole('searchbox', { name: 'Search creators or type an @handle' }).fill('@new_voice');
  await page.getByRole('button', { name: 'Make an offer to @new_voice' }).click();
  await expect(page).toHaveURL('/@new_voice');
  await page.getByRole('spinbutton', { name: 'Your offer' }).fill('150');
  await page.getByRole('textbox', { name: 'Brief' }).fill(BRIEF);
  await page.getByLabel('Your email').fill('founder@example.com');
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/, { timeout: 20_000 });
  await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible();
  const code = new URL(page.url()).pathname.split('/').pop()!;
  expect(await row(code)).toMatchObject({ state: 'requested', unclaimed: true, price_cents: 15000, payment_info: null });
  await shot('offer-sent');

  // 2. new_voice signs in and accepts with a wallet. Still not live.
  await signIn(page, 'new_voice', `/b/${code}`);
  await expect(page.getByText(BRIEF)).toBeVisible();
  await page.getByRole('button', { name: 'Accept' }).click();
  await page.getByRole('dialog', { name: 'Accept' }).getByRole('button', { name: 'Accept' }).click();
  const wallet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
  await wallet.getByRole('button', { name: 'Use my own wallet' }).click();
  await wallet.getByLabel('Wallet address or name').fill(MAYA_WALLET);
  await wallet.getByRole('button', { name: 'Next' }).click();
  await wallet.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Waiting for/ })).toBeVisible();
  expect(await row(code)).toMatchObject({ state: 'accepted', receiver: MAYA_WALLET });
  expect(await db((sql) => sql`select live from kit.creators where handle_lc = 'new_voice'`)).toEqual([{ live: false }]);

  // 3. devtom pays $165 ($150 plus the $15 fee; his free first booking is spent).
  await signIn(page, 'devtom', `/b/${code}`);
  await expect(page.locator('.fprows')).toContainText('Fee$15');
  await page.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page.getByRole('heading', { name: '$165 locked on Base' })).toBeVisible();
  expect(await row(code)).toMatchObject({ state: 'funded', total_cents: 16500 });

  // 4. new_voice posts and pastes the link.
  await signIn(page, 'new_voice', `/b/${code}`);
  await page.getByLabel('Post link').fill(NEW_VOICE_POST);
  await page.getByRole('button', { name: "Done, it's live" }).click();
  await expect(page.getByRole('heading', { name: "It's live" })).toBeVisible();

  // 5. The 24h pass; the sweep pays new_voice $150.
  const t = Date.now();
  await db((sql) => sql`update kit.bookings set live_at = ${new Date(t - 25 * H)}, flag_by = ${new Date(t - H)} where code = ${code}`);
  const r = await page.request.post('/api/sweep', { headers: { authorization: `Bearer ${SECRET}` } });
  expect(r.status()).toBe(200);
  expect(await r.json()).toMatchObject({ moved: 1 });
  const paid = await row(code);
  expect(paid.state).toBe('released');
  await page.goto(`/b/${code}`);
  await expect(page.getByRole('heading', { name: '$150 is yours' })).toBeVisible();
  await shot('paid-new-voice');

  // 6. Signed out: the public receipt, never the brief.
  await page.context().clearCookies();
  await page.goto(`/b/${code}`);
  await expect(page.getByRole('heading', { name: '@new_voice got paid $150' })).toBeVisible();
  await expect(page.getByText('for a post from @devtom')).toBeVisible();
  await expect(page.getByRole('link', { name: /Basescan/ })).toHaveAttribute('href', new RegExp(paid.capture_tx));
  expect(await page.content()).not.toContain(BRIEF);
  await shot('receipt');
});
