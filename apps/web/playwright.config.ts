import { defineConfig } from '@playwright/test';

const external = process.env.KIT_E2E_BASE_URL;
const baseURL = external ?? 'http://localhost:3107';
const TEST_DB = 'postgresql://localhost:5432/earnkit_test';
// Test processes (seed helpers) share the server's test database.
if (!external) process.env.DATABASE_URL ??= TEST_DB;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  // Specs reset and seed the same database, so they run one at a time.
  workers: 1,
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL },
  webServer: external
    ? undefined
    : {
        command: 'next dev -p 3107',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        // The suite makes more cold lookups from one IP in a day than production allows.
        env: { KIT_CHAIN: 'base-sepolia', KIT_FIXTURE_X: '1', KIT_FAKE_ESCROW: '1', DATABASE_URL: TEST_DB, KIT_X_MONTHLY_CAP_USD: '1000', KIT_IP_DAILY_LOOKUPS: '1000', KIT_OWNER_X_IDS: 'fx-samokoro', KIT_BOOK_PER_MINUTE: '100', KIT_CRON_SECRET: 'e2e-cron-secret' },
      },
});
