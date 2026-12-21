import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed, spendFreeBooking } from './helpers/seed';

// The whole money journey, start to finish, on the fake escrow and fixture X (playwright.config.ts).
// No real mail can go out: with the fakes on, every notification row records email_error 'no key'.
// KIT_NOW_OFFSET_MS moves the server's clock, but a running server's env cannot change, so the clock
// "passes" here by moving the booking's own times back (as payout.spec.ts does). The offset itself, and
// that production ignores it, is covered by lib/clock.test.ts.
const SHOTS = join(__dirname, '../../../shots');
const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const SECRET = 'e2e-cron-secret';
const MAYA_LIVE = 'https://x.com/maya_builds/status/1870000000000000001';
const BRIEF = 'Show how Draftbase turns a messy idea into a launch post in one minute.';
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
  test(`journey (${label}): book, change to a lower price, approve, accept, post, clock passes, paid`, async ({ page }) => {
    await page.setViewportSize(size);
    const tag = label === 'phone 390' ? 'phone' : 'desktop';

    // Maya is live at $540 with a payout wallet and an email; Tom (devtom) is signed in.
    await page.goto('/x/test-signin?handle=maya_builds&next=/');
    await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET}, payout_via = 'base', email = 'maya@example.com' where handle_lc = 'maya_builds'`);
    await page.addInitScript((address) => {
      (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
    }, PAYER);
    await page.goto('/x/test-signin?handle=devtom&next=/');

    // 1. The founder books the Video and pays $594 on Base.
    await page.goto('/@maya_builds?book=video');
    const sheet = page.getByRole('dialog');
    await sheet.getByLabel('Brief').fill(BRIEF);
    await sheet.getByRole('button', { name: 'Pay on Base' }).click();
    await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
    await expect(page.getByRole('heading', { name: 'Booked' })).toBeVisible();
    const code = page.url().split('/b/')[1];
    expect(await row(code)).toMatchObject({ state: 'funded', price_cents: 54000, fee_cents: 5400, total_cents: 59400 });

    // 2. Maya suggests a lower price ($450) with a note.
    await page.goto(`/x/test-signin?handle=maya_builds&next=${encodeURIComponent(`/b/${code}`)}`);
    await page.getByRole('button', { name: 'Change' }).click();
    const change = page.getByRole('dialog');
    await change.getByRole('button', { name: 'Date' }).click();
    await change.getByRole('button', { name: 'Price' }).click();
    await change.getByLabel('Price').fill('450');
    await change.getByLabel('Note').fill('A shorter cut, so a lower price.');
    await change.getByRole('button', { name: /^Send to / }).click();
    await expect(page.getByRole('heading', { name: 'Change sent' })).toBeVisible();
    expect((await row(code)).state).toBe('change_requested');

    // 3. The founder approves the lower price in one tap: $495 total, the same payment.
    await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent(`/b/${code}`)}`);
    await expect(page.getByText('Maya suggested a change')).toBeVisible();
    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(page.locator('.fvtot')).toHaveText('$495');
    expect(await row(code)).toMatchObject({ state: 'funded', price_cents: 45000, fee_cents: 4500, total_cents: 49500 });

    // 4. Maya accepts, posts, pastes the link, and it goes live.
    await page.goto(`/x/test-signin?handle=maya_builds&next=${encodeURIComponent(`/b/${code}`)}`);
    await page.getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByRole('heading', { name: 'Accepted' })).toBeVisible();
    await page.getByLabel('Post link').fill(MAYA_LIVE);
    await page.getByRole('button', { name: "Done, it's live" }).click();
    await expect(page.getByRole('heading', { name: "It's live" })).toBeVisible();
    const live = await row(code);
    expect(live.state).toBe('live');

    // 5. The flag window runs out. The sweep releases the money: the creator gets $450, the fee $45 goes to EarnKit.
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

    // 6. Maya sees Earned $450 and the paid page; the creator's bell has booked, then paid.
    await page.goto('/home');
    await expect(page.locator('.hearn')).toHaveText('$450');
    await page.getByRole('button', { name: 'Notifications' }).click();
    await expect(page.getByRole('link', { name: 'Tom Reyes booked you · $540' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Tom Reyes paid you · $450' })).toBeVisible();
    await page.screenshot({ path: join(SHOTS, `v71-task7-bell-${tag}.png`) });
    await page.goto(`/b/${code}`);
    await expect(page.getByRole('heading', { name: '$450 is yours' })).toBeVisible();
    await expect(page.getByText('In your Base Account, as USDC')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Basescan' })).toHaveAttribute('href', new RegExp(paid.capture_tx));
    await page.screenshot({ path: join(SHOTS, `v71-task7-paid-${tag}.png`) });

    // 7. The founder sees Paid.
    await page.goto(`/x/test-signin?handle=devtom&next=${encodeURIComponent(`/b/${code}`)}`);
    await expect(page.getByText('Maya was paid.')).toBeVisible();
    await expect(page.locator('.fvtot')).toHaveText('$495');
    const dad = await db((sql) => sql`select kind from kit.notifications where user_x_id = 'fx-devtom' and booking_code = ${code}`);
    expect(dad.length).toBeGreaterThanOrEqual(1);
    await page.screenshot({ path: join(SHOTS, `v71-task7-founder-paid-${tag}.png`) });

    // 8. Notifications: Maya got booked, change_answered and released; nothing was mailed.
    const mine = await db((sql) => sql`select kind, email_error from kit.notifications where user_x_id = 'fx-maya_builds' and booking_code = ${code} order by id`);
    expect(mine.map((n) => n.kind)).toEqual(['booked', 'change_answered', 'released']);
    const all = await db((sql) => sql`select email_error, emailed_at from kit.notifications`);
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const n of all) {
      expect(n.emailed_at).toBeNull();
      expect(n.email_error).not.toMatch(/^failed/);
    }
    expect(mine.every((n) => n.email_error === 'no key')).toBe(true);
  });
}
