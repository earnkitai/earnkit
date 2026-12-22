import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed } from './helpers/seed';

// The server runs with KIT_FIXTURE_X=1, KIT_FAKE_ESCROW=1 and KIT_OWNER_X_IDS=fx-samokoro (playwright.config.ts).
const SHOTS = join(__dirname, '../../../shots');

async function db<T>(f: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await f(sql);
  } finally {
    await sql.end();
  }
}

test.beforeEach(async () => {
  await seed();
});

test('Home shows the founder line only from 10 live creators, owners not counted', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Launching something\? Book creators on X\./ })).toHaveCount(0);
  await db(async (sql) => {
    for (let i = 0; i < 4; i++) await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, live) values (${`e2e-x${i}`}, ${`extra${i}`}, ${`extra${i}`}, ${`Extra ${i}`}, true)`;
    await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, live) values ('fx-samokoro', 'samokoro2', 'samokoro2', 'Owner', true)`;
  });
  await page.goto('/');
  // 6 seeded live + 4 = 10 (the owner's row does not count).
  const line = page.getByRole('link', { name: /Launching something\? Book creators on X\./ });
  await expect(line).toBeVisible();
  await expect(line).toHaveAttribute('href', '/creators');
  await page.screenshot({ path: join(SHOTS, 'v71-task5-home-line.png') });
  await db((sql) => sql`update kit.creators set live = false where x_user_id = 'e2e-x0'`);
  await page.goto('/');
  await expect(line).toHaveCount(0);
});
