import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';
import base from './playwright.config';

const server = base.webServer as Exclude<PlaywrightTestConfig['webServer'], undefined | unknown[]> | undefined;

/** The site with intros on, with a payment service and a mail service that live in the server. Runs after the other suite: two dev servers can't share this folder. */
export default defineConfig({
  ...base,
  testDir: './e2e/intros',
  testIgnore: [],
  webServer: server && {
    ...server,
    reuseExistingServer: false,
    env: { ...server.env, KIT_INTROS: '1', KIT_FAKE_STRIPE: '1', KIT_FAKE_MAIL: '1', KIT_FAKE_AI: '1', KIT_INTROS_PER_HOUR: '1000', KIT_SITE_URL: String(server.url) },
  },
});
