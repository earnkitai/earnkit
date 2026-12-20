import { defineConfig } from '@playwright/test';

const external = process.env.KIT_E2E_BASE_URL;
const baseURL = external ?? 'http://localhost:3107';

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  use: { baseURL },
  webServer: external
    ? undefined
    : {
        command: 'next dev -p 3107',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: { KIT_FIXTURE_X: '1' },
      },
});
