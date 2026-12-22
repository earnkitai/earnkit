import { expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { E2E_CHAIN_ID, spendFreeBooking } from './seed';

// The server runs with KIT_FIXTURE_X=1 and KIT_FAKE_ESCROW=1 (playwright.config.ts).
export const MAYA_WALLET = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
export const PAYER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const D = 24 * 3600_000;

export async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}

export const signIn = (page: Page, who: string, next: string) => page.goto(`/x/test-signin?handle=${who}&next=${encodeURIComponent(next)}`);
export const row = (code: string) => db(async (sql) => (await sql`select * from kit.bookings where code = ${code}`)[0]);

/**
 * devtom's Video request to maya_builds ($540, the must-haves given), which maya accepted (receiver her
 * wallet, due in 10 days); devtom then pays $594 on Base (his free first booking is spent) through the page,
 * with the test signer standing in for Base Account. Leaves devtom signed in. Call after seed().
 */
export async function paidBooking(page: Page, o: { code?: string; link?: string | null; tag?: string | null; brief?: string } = {}): Promise<string> {
  const code = o.code ?? 'paidbook22';
  await signIn(page, 'maya_builds', '/');
  await signIn(page, 'devtom', '/');
  await spendFreeBooking('devtom');
  await db(async (sql) => {
    await sql`update kit.creators set live = true, price_video = 540, payout_address = ${MAYA_WALLET}, payout_via = 'base' where handle_lc = 'maya_builds'`;
    const now = Date.now();
    await sql`
      insert into kit.bookings (chain_id, code, creator_id, founder_id, format, brief, link, must_tag, preferred_at, price_cents, fee_cents, total_cents,
        state, receiver, accepted_at, due_at, reply_by, created_at, updated_at)
      select ${E2E_CHAIN_ID}, ${code}, c.id, f.id, 'video', ${o.brief ?? 'Show how Draftbase turns a messy idea into a launch post.'},
        ${o.link === undefined ? 'https://draftbase.dev' : o.link}, ${o.tag === undefined ? 'devtom' : o.tag}, ${new Date(now + 10 * D)},
        54000, 5400, 59400, 'accepted', ${MAYA_WALLET}, ${new Date(now - 60_000)}, ${new Date(now + 10 * D)}, ${new Date(now + 2 * D)},
        ${new Date(now - 2 * 60_000)}, now()
      from kit.creators c, kit.creators f where c.handle_lc = 'maya_builds' and f.x_user_id = 'fx-devtom'`;
  });
  await page.addInitScript((address) => {
    (window as unknown as Record<string, unknown>).__kitTestSigner = { address, signTypedData: async () => `0x${'11'.repeat(65)}` };
  }, PAYER);
  await signIn(page, 'devtom', `/b/${code}`);
  await page.getByRole('button', { name: 'Pay on Base' }).click();
  await expect(page.getByRole('heading', { name: '$594 locked on Base' })).toBeVisible();
  expect((await row(code)).state).toBe('funded');
  return code;
}
