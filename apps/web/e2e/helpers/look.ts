import { expect, type Page } from '@playwright/test';
import { join } from 'node:path';

/** Screenshots only when KIT_SHOTS names a folder. */
export const SHOTS = process.env.KIT_SHOTS;
export const SIZES = { 1280: { width: 1280, height: 900 }, 390: { width: 390, height: 844 } } as const;

/** Both sizes, saved when asked for, and never a sideways scroll. */
export async function look(page: Page, name: string) {
  for (const [w, size] of Object.entries(SIZES)) {
    await page.setViewportSize(size);
    await page.waitForTimeout(SHOTS ? 400 : 50);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${name} at ${w} scrolls sideways`).toBeLessThanOrEqual(0);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${w}.png`), fullPage: true });
  }
  await page.setViewportSize(SIZES[1280]);
}

/** Holds the page's scripts back, as a slow phone does, until release. Then `ready` waits for React on that element. */
export async function slowScripts(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(/\/_next\/static\/.*\.js/, async (route) => {
    await held;
    await route.continue();
  });
  const ready = (selector: string) =>
    expect.poll(() => page.locator(selector).evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps')))).toBe(true);
  return { release, ready };
}
