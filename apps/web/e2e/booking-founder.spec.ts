import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import postgres from 'postgres';
import { seed } from './helpers/seed';

// The server runs with KIT_FIXTURE_X=1, KIT_FAKE_ESCROW=1 and KIT_OWNER_X_IDS=fx-samokoro (playwright.config.ts).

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

