import { defineConfig } from '@playwright/test';
import { isTestDb } from './lib/test-db-url';

const external = process.env.KIT_E2E_BASE_URL;
const port = process.env.KIT_E2E_PORT ?? '3107';
const baseURL = external ?? `http://localhost:${port}`;
const TEST_DB = isTestDb(process.env.DATABASE_URL) ? (process.env.DATABASE_URL as string) : 'postgresql://localhost:5432/earnkit_test';
// Test processes (seed helpers) share the server's test database.
if (!external) process.env.DATABASE_URL = TEST_DB;

export default defineConfig({
  // The site while intros are off, which is what production shows. While they are on: playwright.intros.config.ts.
  testDir: './e2e',
  testIgnore: '**/intros/**',
  timeout: 30_000,
  // Specs reset and seed the same database, so they run one at a time.
  workers: 1,
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL },
  webServer: external
    ? undefined
    : {
        command: `next dev -p ${port}`,
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        // The suite makes more cold lookups from one IP in a day than production allows.
        env: { KIT_CHAIN: 'base-sepolia', KIT_FIXTURE_X: '1', KIT_FAKE_ESCROW: '1', KIT_FAKE_MAIL: '1', DATABASE_URL: TEST_DB, KIT_X_MONTHLY_CAP_USD: '1000', KIT_IP_DAILY_LOOKUPS: '1000', KIT_OWNER_X_IDS: 'fx-samokoro', KIT_BOOK_PER_MINUTE: '100', KIT_PASTE_PER_HOUR: '100', KIT_ACT_PER_MINUTE: '200', KIT_CRON_SECRET: 'e2e-cron-secret', KIT_HOME_CACHE_MS: '0', KIT_INTROS: '0', ...(process.env.KIT_LEGACY_ORIGIN ? { KIT_LEGACY_ORIGIN: process.env.KIT_LEGACY_ORIGIN } : {}) },
      },
});
