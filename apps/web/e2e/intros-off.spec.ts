import { expect, test } from '@playwright/test';
import { signIn } from './helpers/booking';
import { seed } from './helpers/seed';

// While intros are off nothing of them can be found, but that emails already sent can still be stopped. That the rest is as it was is what the other specs say.

test('intros are off: no page, no picture, no test page, no word of them', async ({ page }) => {
  await seed(false);
  for (const path of ['/intro', '/intro?q=code', '/intro/open?l=x', '/intro/opengraph-image', '/intro/logo/1', '/intros', '/intros/needs', '/i/aaaaaaaaaa', '/i/aaaaaaaaaa/logo', '/creators/join', '/test', '/test/mail', '/test/pay/cs_1', '/test/open'])
    expect((await page.request.get(path)).status(), path).toBe(404);
  // Its link is not one of ours, so it says so; but it is there.
  expect((await page.request.get('/intro/off?l=x')).status()).toBe(400);
  await signIn(page, 'maya_builds', '/home');
  for (const path of ['/', '/home', '/people', '/people/welcome', '/creators', '/docs', '/sitemap.xml']) expect(await (await page.request.get(path)).text(), path).not.toMatch(/href="\/intros?["/?]|\/intro<|Get an intro/);
});
