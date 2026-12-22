import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed, spendFreeBooking } from './helpers/seed';

// The server runs with KIT_FIXTURE_X=1 and KIT_FAKE_ESCROW=1 (playwright.config.ts).
const SHOTS = join(__dirname, '../../../shots');
const WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const D = 24 * 3600_000;

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}

const signIn = (page: Page, who: string, next: string) => page.goto(`/x/test-signin?handle=${who}&next=${encodeURIComponent(next)}`);
const row = (code: string) => db(async (sql) => (await sql`select * from kit.bookings where code = ${code}`)[0]);

/**
 * maya_builds is live with no payout wallet saved; devtom has sent three requests (as the request sheet would:
 * state requested, reply_by +72h). Returns their codes.
 */
async function threeRequests(page: Page): Promise<string[]> {
  await signIn(page, 'maya_builds', '/');
  await signIn(page, 'devtom', '/');
  const now = Date.now();
  await db((sql) => sql`update kit.creators set live = true, price_video = 540, payout_address = null where handle_lc = 'maya_builds'`);
  const codes = ['aaaaaaaaab', 'aaaaaaaaac', 'aaaaaaaaad'];
  for (const [i, code] of codes.entries()) {
    await db(
      (sql) => sql`
        insert into kit.bookings (chain_id, code, creator_id, founder_id, format, brief, link, must_tag, preferred_at, price_cents, fee_cents, total_cents, state, reply_by, created_at, updated_at)
        select 84532, ${code}, c.id, f.id, 'video', ${`Show the new Draftbase dashboard ${i + 1}`}, 'https://draftbase.com/launch', 'devtom', ${new Date(now + 10 * D)}, 54000, 5400, 59400, 'requested',
          ${new Date(now + 72 * 3600_000 - i * 3600_000)}, ${new Date(now - i * 1000)}, now()
        from kit.creators c, kit.creators f where c.handle_lc = 'maya_builds' and f.handle_lc = 'devtom'`,
    );
  }
  return codes;
}

for (const [name, size] of [['1280', { width: 1280, height: 900 }], ['390', { width: 390, height: 844 }]] as const) {
  test.describe(`request answers (${name})`, () => {
    test.beforeEach(async ({ page }) => {
      await seed();
      await page.setViewportSize(size);
    });

    test('accept asks for the wallet, counter reaches the founder, decline shows the reason; the founder pays after the yes', async ({ page }) => {
      const [a, b, c] = await threeRequests(page);
      // devtom's free first booking is used, so these carry the 10% fee. Base Account is stood in for by the test signer.
      await spendFreeBooking('devtom');
      await page.addInitScript((address) => {
        (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
      }, PAYER);

      // Accept: the request shows offer, date and must-haves; no wallet saved, so Accept asks for one.
      await signIn(page, 'maya_builds', `/b/${a}`);
      await expect(page.getByText('$540', { exact: true })).toBeVisible();
      await expect(page.getByText(/Video · by /)).toBeVisible();
      await expect(page.getByRole('list', { name: 'Must-haves' })).toContainText('https://draftbase.com/launch');
      await expect(page.getByRole('list', { name: 'Must-haves' })).toContainText('@devtom');
      await page.screenshot({ path: join(SHOTS, `v72-task4-request-${name}.png`) });
      await page.getByRole('button', { name: 'Accept' }).click();
      await expect(page.getByRole('dialog', { name: 'Accept' })).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `v72-task4-accept-${name}.png`) });
      await page.getByRole('dialog', { name: 'Accept' }).getByRole('button', { name: 'Accept' }).click();
      const wallet = page.getByRole('dialog', { name: 'Where should founders pay you?' });
      await wallet.getByRole('button', { name: 'Use my own wallet' }).click();
      await wallet.getByLabel('Wallet address or name').fill(WALLET);
      await wallet.getByRole('button', { name: 'Next' }).click();
      await page.screenshot({ path: join(SHOTS, `v72-task4-wallet-${name}.png`) });
      await wallet.getByRole('button', { name: 'Accept', exact: true }).click();
      await expect(page.getByRole('heading', { name: /Waiting for Tom Reyes to pay \$540/ })).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `v72-task4-waiting-pay-${name}.png`) });
      const accepted = await row(a);
      expect(accepted.state).toBe('accepted');
      expect(accepted.receiver).toBe(WALLET);

      // Counter: $450, the wallet is already saved so there is no wallet step.
      await page.goto(`/b/${b}`);
      await page.getByRole('button', { name: 'Counter' }).click();
      const sheet = page.getByRole('dialog', { name: 'Counter' });
      await sheet.getByRole('spinbutton', { name: 'Price' }).fill('450');
      await sheet.getByLabel('Note').fill('Away until the 28th, so a little later works for me.');
      await page.screenshot({ path: join(SHOTS, `v72-task4-counter-${name}.png`) });
      await sheet.getByRole('button', { name: /Send to/ }).click();
      await expect(page.getByRole('heading', { name: /Waiting for Tom Reyes/ })).toBeVisible();
      expect((await row(b)).state).toBe('countered');

      // Decline: Ask is too much.
      await page.goto(`/b/${c}`);
      await page.getByRole('button', { name: 'Decline' }).click();
      await page.getByRole('button', { name: 'Ask is too much' }).click();
      await page.getByRole('dialog', { name: 'Decline?' }).getByRole('button', { name: 'Decline' }).click();
      await expect(page.getByRole('heading', { name: 'Declined' })).toBeVisible();
      expect((await row(c)).decline_reason).toBe('Ask is too much');

      // Home Needs you is empty of these (answered); /bookings lists them as Accepted, Requested, Closed.
      await page.goto('/home');
      await expect(page.getByRole('list', { name: 'Needs you' })).toHaveCount(0);
      await page.goto('/bookings');
      const toYou = page.getByRole('list', { name: 'Requests to you' });
      await expect(toYou.getByText(/^Accepted/)).toBeVisible();
      await expect(toYou.getByText(/^Requested/)).toBeVisible();
      await expect(toYou.getByText(/^Closed/)).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `v72-task4-bookings-${name}.png`) });

      // The founder: accepted shows the pay card (nothing held yet), the counter shows Take it, the decline shows the reason.
      await signIn(page, 'devtom', `/b/${a}`);
      await expect(page.getByRole('heading', { name: '@maya_builds said yes.' })).toBeVisible();
      await expect(page.locator('main')).not.toContainText(/held|locked/i);
      await expect(page.locator('.fprows')).toContainText('Price$540');
      await expect(page.locator('.fprows')).toContainText('Fee$54');
      await expect(page.locator('.fprows')).toContainText('Total$594');
      await expect(page.getByText(/^Pay by [A-Z][a-z]{2} \d{1,2} or the request closes\.$/)).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `v72-task5-pay-${name}.png`), animations: 'disabled' });
      await page.getByRole('button', { name: 'Pay on Base' }).click();
      await expect(page.getByRole('heading', { name: '$594 locked on Base' })).toBeVisible();
      await expect(page.getByText(/^@maya_builds posts by [A-Z][a-z]{2} \d{1,2}$/)).toBeVisible();
      await expect(page.getByText('If not, it comes back to you.')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Basescan' })).toHaveAttribute('href', /^https:\/\/sepolia\.basescan\.org\/tx\/0x[0-9a-f]{64}$/);
      await page.screenshot({ path: join(SHOTS, `v72-task5-locked-${name}.png`), animations: 'disabled' });
      const paid = await row(a);
      expect(paid.state).toBe('funded');
      expect(paid.total_cents).toBe(59400);
      expect(paid.fee_waived).toBe(false);
      expect(paid.payer).toBe(PAYER);
      expect(paid.payment_info.receiver).toBe(WALLET);

      await page.goto(`/b/${b}`);
      await expect(page.getByRole('heading', { name: /suggests \$450/ })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Take it' })).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `v72-task4-founder-counter-${name}.png`) });
      await page.getByRole('button', { name: 'Take it' }).click();
      await expect(page.getByRole('heading', { name: '@maya_builds said yes.' })).toBeVisible();
      const taken = await row(b);
      expect(taken.state).toBe('accepted');
      expect(taken.price_cents).toBe(45000);
      expect(taken.receiver).toBe(WALLET);
      // Not enough USDC: the short line and Add funds, nothing authorized.
      await page.evaluate(() => {
        (window as unknown as { __kitTestSigner: { balance?: string } }).__kitTestSigner.balance = '0';
      });
      await page.getByRole('button', { name: 'Pay on Base' }).click();
      await expect(page.getByText('You need $495 USDC on Base.')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Add funds' })).toHaveAttribute('href', 'https://keys.coinbase.com');
      await page.screenshot({ path: join(SHOTS, `v72-task5-short-${name}.png`), animations: 'disabled' });
      expect((await row(b)).state).toBe('accepted');
      await page.goto(`/b/${c}`);
      await expect(page.getByText(/said no: Ask is too much/)).toBeVisible();
      await page.screenshot({ path: join(SHOTS, `v72-task4-founder-declined-${name}.png`) });
      await page.goto('/bookings');
      await expect(page.getByRole('list', { name: 'Your requests' })).toBeVisible();
    });
  });
}

test('a request sent to maya shows in her Needs you as Reply by', async ({ page }) => {
  await seed();
  const [a] = await threeRequests(page);
  await signIn(page, 'maya_builds', '/home');
  const needs = page.getByRole('list', { name: 'Needs you' });
  await expect(needs.getByText(/Reply by /).first()).toBeVisible();
  await needs.getByRole('link').first().click();
  await expect(page).toHaveURL(/\/b\/[a-z2-7]{10}$/);
  expect(a).toBeTruthy();
});

test('Request again: a released booking prefills brief, link and tag for its founder only', async ({ page }) => {
  await seed();
  const [a] = await threeRequests(page);
  await db((sql) => sql`update kit.bookings set state = 'released', released_at = now(), closed_at = now(), funded_at = now() where code = ${a}`);
  await signIn(page, 'devtom', `/@maya_builds?book=video&brief=${a}`);
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByLabel('Brief')).toHaveValue('Show the new Draftbase dashboard 1');
  await expect(sheet.getByLabel('Your link')).toHaveValue('https://draftbase.com/launch');
  await expect(sheet.getByLabel('Handle to tag')).toHaveValue('@devtom');
  await page.goto('/bookings');
  await page.getByRole('link', { name: 'Request again' }).click();
  await expect(page).toHaveURL(new RegExp(`/@maya_builds\\?book=video&brief=${a}$`));
  await expect(page.getByRole('dialog').getByLabel('Brief')).toHaveValue('Show the new Draftbase dashboard 1');
  // Someone who was not its founder gets an empty sheet.
  await signIn(page, 'ana_ships', `/@maya_builds?book=video&brief=${a}`);
  await expect(page.getByRole('dialog').getByLabel('Brief')).toHaveValue('');
});

test('a total that changed before paying is shown first; only the second tap signs', async ({ page }) => {
  await seed();
  await page.setViewportSize({ width: 390, height: 844 });
  const [a] = await threeRequests(page);
  // maya said yes (receiver fixed); devtom's free first booking is unused, so the card shows $540 with no fee.
  await db(
    (sql) => sql`update kit.bookings set state = 'accepted', receiver = ${WALLET}, accepted_at = now(), due_at = now() + interval '10 days',
      reply_by = now() + interval '48 hours' where code = ${a}`,
  );
  await page.addInitScript((address) => {
    const w = window as unknown as Record<string, unknown>;
    w.__kitSigns = 0;
    w.__kitTestSigner = {
      address,
      signTypedData: async () => {
        w.__kitSigns = (w.__kitSigns as number) + 1;
        return `0x${'11'.repeat(65)}`;
      },
    };
  }, PAYER);
  await signIn(page, 'devtom', `/b/${a}`);
  await expect(page.locator('.fprows')).toContainText('Fee$0 · first booking');
  await expect(page.locator('.fprows')).toContainText('Total$540');
  // The free booking is used elsewhere before the tap: the server's total is now $594.
  await spendFreeBooking('devtom');
  await page.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page.getByText('Your free booking was used. New total $594.')).toBeVisible();
  await expect(page.locator('.fprows')).toContainText('Fee$54');
  await expect(page.locator('.fprows')).toContainText('Total$594');
  expect(await page.evaluate(() => (window as unknown as { __kitSigns: number }).__kitSigns)).toBe(0);
  expect((await row(a)).state).toBe('accepted');
  await page.screenshot({ path: join(SHOTS, 'v72-task5-new-total-390.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page.getByRole('heading', { name: '$594 locked on Base' })).toBeVisible();
  expect((await row(a)).total_cents).toBe(59400);
});
