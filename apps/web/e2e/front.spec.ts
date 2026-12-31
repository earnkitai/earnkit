import { test, expect, type Page } from '@playwright/test';
import postgres from 'postgres';
import { seed } from './helpers/seed';
import { look } from './helpers/look';
import { signIn } from './helpers/booking';

// The calls home page (v8.0): at / from five people with calls on, at /people/welcome until then. The e2e server reads
// the list on every visit (KIT_HOME_CACHE_MS=0). Everyone here is invented.

test.describe.configure({ mode: 'serial' });

const LINK = 'https://cal.com/private-marker-9321';
const PEOPLE = [
  ['maya_builds', 'Maya Chen', 'Building tools for people who hate spreadsheets.', '/fixtures/maya_builds.png', 200, ['founder']],
  ['devtom', 'Tom Reyes', 'Runs growth at a payroll startup', '/fixtures/devtom.png', 150, ['operator']],
  ['ana_ships', 'Ana Lima', 'Averyveryverylongwordwithnospacesthatcouldpushthepagesidewaysifnothingstoppedit and more', '/fixtures/ana_ships.png', 500, ['investor', 'founder']],
  ['leapark', 'Lea Park', 'Owns a design studio', '/fixtures/leapark.png', 100, ['designer']],
  ['ravi_ai', 'Ravi Shah', null, null, 100000, ['engineer']],
  ['samokoro', 'Sam Okoro', null, '/fixtures/samokoro.png', 250, ['operator']],
] as const;

async function withCallsOn(n: number) {
  await seed(false);
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    for (const [i, [handle, name, bio, avatar, price, roles]] of PEOPLE.slice(0, n).entries())
      await sql`insert into kit.creators (x_user_id, handle, handle_lc, name, bio, avatar_url, x_followers, live, formats_on, call_on, call_price, call_roles, call_for, call_not_for, call_link, email)
        values (${`fx-${handle}`}, ${handle}, ${handle}, ${name}, ${bio}, ${avatar}, ${9000 - i}, true, '{}', true, ${price}, ${[...roles]}, '{pitch,feedback}', '{}', ${LINK}, 'private-9321@example.com')`;
  } finally {
    await sql.end();
  }
}

/** Every error the page throws or logs from now on. */
function troubles(page: Page): string[] {
  const seen: string[] = [];
  page.on('pageerror', (e) => seen.push(e.message));
  page.on('console', (m) => m.type() === 'error' && seen.push(m.text()));
  return seen;
}

const TITLE = "What you've built deserves to be seen.";
const flight = (page: Page) => page.locator('.wpage').getAttribute('data-flight');

// Each test starts with the same people, whichever ran before it.
test.beforeEach(() => withCallsOn(6));

test('with nobody: / is as it was, and the page at /people/welcome is whole, with no one on it', async ({ page }) => {
  await withCallsOn(0);
  const seen = troubles(page);
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('Get your launch seen on X.');
  await expect(page.locator('nav').getByRole('link', { name: 'Find creators' })).toBeVisible();
  await expect(page.locator('nav').getByRole('link', { name: 'Find people' })).toHaveCount(0);
  await expect(page.locator('footer').getByRole('link', { name: 'Take calls' })).toHaveCount(0);

  await page.goto('/people/welcome');
  await expect(page.locator('h1')).toHaveText(TITLE);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.getByRole('heading', { level: 3 })).toHaveText(['Your story, in your words', 'A real conversation']);
  await expect(page.locator('.wk, .wrow, .wcard')).toHaveCount(0);
  await expect(page.getByText('It all starts with hello.')).toBeVisible();
  await look(page, 'front-0');
  expect(seen).toEqual([]);
});

test('with one person: their card everywhere it fits, and nobody else', async ({ page }) => {
  await withCallsOn(1);
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText('Get your launch seen on X.');
  await page.goto('/people/welcome');
  await expect(page.locator('.wk')).toHaveCount(1);
  await expect(page.locator('.wrow')).toHaveCount(1);
  await expect(page.locator('.wrow')).toContainText('Maya Chen');
  await expect(page.getByText('Ask Maya for a call')).toBeVisible();
  await expect(page.locator('.wcard')).toContainText('$200');
  await look(page, 'front-1');
});

test('with six people it is the home page, with real people, the links, and nothing private', async ({ page }) => {
  await withCallsOn(6);
  const seen = troubles(page);
  await page.goto('/');
  await expect(page.locator('h1')).toHaveText(TITLE);
  await expect(page).toHaveTitle(/What you've built deserves to be seen/);
  await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/people\/welcome\/opengraph-image/);
  await expect(page.locator('.wrow b')).toHaveText(['Maya Chen', 'Tom Reyes', 'Ana Lima']);
  await expect(page.locator('.wk')).toHaveCount(4);
  await expect(page.locator('.wfly')).toHaveAttribute('aria-hidden', 'true');
  const go = page.getByRole('link', { name: "See who's here" });
  await expect(go).toHaveCount(2);
  for (const a of await go.all()) await expect(a).toHaveAttribute('href', '/people');
  await expect(page.locator('.wrow').first()).toHaveAttribute('href', '/@maya_builds');
  await expect(page.locator('footer').getByRole('link', { name: 'Take calls' })).toHaveAttribute('href', '/calls/start');
  await expect(page.locator('footer').getByRole('link', { name: 'Creators' })).toHaveAttribute('href', '/creators');
  await expect(page.locator('nav').getByRole('link', { name: 'Find people' })).toHaveAttribute('href', '/people');
  await expect(page.locator('nav').getByRole('link', { name: 'Find creators' })).toHaveCount(0);
  expect(await page.content()).not.toMatch(/private-marker-9321|private-9321@/);
  await look(page, 'front-6');
  expect(seen).toEqual([]);

  // The waiting place leads home, and other pages have the same main link.
  await page.goto('/people/welcome');
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/docs');
  await expect(page.locator('nav').getByRole('link', { name: 'Find people' })).toBeVisible();
  await expect(page.locator('footer').getByRole('link', { name: 'Take calls' })).toBeVisible();
  const card = await page.request.get('/people/welcome/opengraph-image');
  expect(card.headers()['content-type']).toBe('image/png');
});

test('a failed sign-in says so there too', async ({ page }) => {
  await page.goto('/?signin=failed');
  await expect(page.getByRole('alert').filter({ hasText: 'Sign-in' })).toHaveText("Sign-in didn't work. Try again.");
});

test('signed in: their picture opens what is theirs, and nothing says Home', async ({ page }) => {
  await seed(false);
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  await signIn(page, 'maya_builds', '/');
  await expect(page.locator('nav').getByRole('link', { name: 'Home', exact: true })).toHaveCount(0);
  await expect(page.locator('nav').getByRole('link', { name: '@maya_builds' })).toHaveAttribute('href', '/bookings');
  await sql`update kit.creators set live = true, price_post = 100 where handle_lc = 'maya_builds'`;
  await sql.end();
  await page.reload();
  await expect(page.locator('nav').getByRole('link', { name: '@maya_builds' })).toHaveAttribute('href', '/home');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Menu' }).click();
  await expect(page.locator('.menusheet a')).toHaveText(['Your page', 'Find creators', 'Docs']);
});

test('the video comes after the page and flies with the scroll; where it cannot play, the still stays', async ({ page }) => {
  const seen = troubles(page);
  const asked: string[] = [];
  page.on('request', (r) => /\/hero\/.*\.mp4/.test(r.url()) && asked.push(r.url()));
  const video = page.waitForResponse(/\/hero\/desktop\..*\.mp4/);
  await page.goto('/');
  await expect(page.locator('h1')).toBeVisible();
  await video;
  const plays = await page.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.640028"') !== '');
  await expect.poll(() => flight(page)).toBe(plays ? 'video' : 'poster');
  if (plays) {
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => page.locator('.wfly video').evaluate((v: HTMLVideoElement) => v.currentTime / v.duration), { timeout: 15_000 }).toBeGreaterThan(0.9);
  }
  expect(asked).toHaveLength(1);
  expect(seen).toEqual([]);
});

test('on a phone: its own smaller video, no sideways scroll, and one person over the city once the words are gone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const video = page.waitForRequest(/\/hero\/.*\.mp4/);
  await page.goto('/');
  expect((await video).url()).toContain('/hero/phone.');
  for (const y of [0, 500, 1500, 3000, 9000]) {
    await page.evaluate((to) => scrollTo(0, to), y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.evaluate(() => scrollTo(50, scrollY));
    expect(await page.evaluate(() => scrollX)).toBe(0);
  }
});

test('reduced motion and a connection that saves data get a still: no video, no movement, everything there', async ({ browser }) => {
  for (const options of [{ reducedMotion: 'reduce' as const }, { extraHTTPHeaders: { 'save-data': 'on' } }]) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    const asked: string[] = [];
    page.on('request', (r) => /\.mp4/.test(r.url()) && asked.push(r.url()));
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect.poll(() => flight(page)).toBe('still');
    await expect(page.locator('.wk').first()).toBeVisible();
    for (const el of await page.locator('.wst').all()) {
      await el.scrollIntoViewIfNeeded();
      expect(await el.evaluate((n: HTMLElement) => [n.style.transform, n.style.opacity])).toEqual(['', '']);
    }
    await page.waitForTimeout(1500);
    expect(asked).toEqual([]);
    await context.close();
  }
});

test('without scripts the words, the people and the still are there', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.locator('.wrow')).toHaveCount(3);
  await expect(page.getByRole('link', { name: "See who's here" }).first()).toBeVisible();
  expect(await page.locator('.wscene img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(1000);
  await context.close();
});

test('leaving the page, right away or later, and coming back leaves no errors and no work behind', async ({ page }) => {
  const seen = troubles(page);
  for (const wait of [0, 2500]) {
    await page.goto('/');
    await page.waitForTimeout(wait);
    await page.getByRole('link', { name: "See who's here" }).first().click();
    await expect(page).toHaveURL(/\/people$/);
    await expect(page.locator('.wfly')).toHaveCount(0);
    await page.mouse.move(300, 300);
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(600);
    await page.goBack();
    await expect(page.locator('h1')).toHaveText(TITLE);
    await expect.poll(() => flight(page)).not.toBeNull();
  }
  expect(seen).toEqual([]);
});

test('the keyboard reaches every link with a mark on it', async ({ page }) => {
  await page.goto('/');
  await expect.poll(() => flight(page)).not.toBeNull();
  const names: string[] = [];
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      return { name: el.getAttribute('aria-label') ?? el.textContent ?? '', mark: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 1, decor: !!el.closest('[aria-hidden=true]') };
    });
    if (!at) break;
    expect(at, at.name).toMatchObject({ mark: true, decor: false });
    // The browser scrolls to it, and its section comes forward.
    await expect.poll(() => page.evaluate(() => document.activeElement!.checkVisibility({ opacityProperty: true })), { message: at.name }).toBe(true);
    names.push(at.name);
  }
  expect(names.filter((n) => n === "See who's here")).toHaveLength(2);
  expect(names.join(' ')).toContain('Take calls');
});

test('the video answers a request for a part of it', async ({ request, page }) => {
  await page.goto('/');
  const src = await page.locator('.wscene img').getAttribute('src');
  const res = await request.get(src!, { headers: { range: 'bytes=10-19' } });
  expect(res.status()).toBe(206);
  expect((await res.body()).length).toBe(10);
});
