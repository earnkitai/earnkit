import { test, expect } from '@playwright/test';
import postgres from 'postgres';
import { seed } from './helpers/seed';

test.describe.configure({ mode: 'serial' });

async function db<T>(fn: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

test.describe('a live member', () => {
  test.beforeAll(async () => {
    await seed(true);
    await db((sql) => sql`update kit.creators set bio = 'Building AI tools in public' where handle_lc = 'maya_builds'`);
    await db((sql) => sql`update kit.x_profiles set engagement = 0.0312, followers = 400000, reach_p90 = 39000 where handle_lc = 'maya_builds'`);
    await db((sql) => sql`update kit.creators set topics = '{AI,Dev tools,Crypto}' where handle_lc = 'maya_builds'`);
  });

  test('shows the real audience line with up to two topics and the checks', async ({ page }) => {
    await page.goto('/@maya_builds');
    await expect(page.getByText('✓ Real audience · posts about AI and Dev tools')).toBeVisible();
    await page.getByText('✓ Real audience').click();
    await expect(page.getByText('✓ Steady, not one viral post')).toBeVisible();
    await expect(page.getByText('✓ 3.1% engage')).toBeVisible();
    await expect(page.getByText('✓ 9.6% of followers see a typical post')).toBeVisible();
  });

  test('shows nothing when the audience is unknown', async ({ page }) => {
    await db((sql) => sql`update kit.x_profiles set reach_p90 = null where handle_lc = 'maya_builds'`);
    await page.goto('/@maya_builds');
    await expect(page.getByText('Real audience')).toHaveCount(0);
    await expect(page.getByText('Audience looks inflated')).toHaveCount(0);
    await db((sql) => sql`update kit.x_profiles set reach_p90 = 39000 where handle_lc = 'maya_builds'`);
  });

  test('shows prices, stats, a Book button per format, title, canonical and JSON-LD', async ({ page }) => {
    const res = await page.goto('/@maya_builds');
    expect(res?.status()).toBe(200);
    await expect(page).toHaveTitle('Maya Chen (@maya_builds) on EarnKit: $180 a post');
    await expect(page.getByRole('heading', { level: 1, name: 'Maya Chen' })).toBeVisible();
    await expect(page.getByText('@maya_builds · Building AI tools in public')).toBeVisible();
    await expect(page.getByText('38.2k')).toBeVisible();
    await expect(page.getByText('See a typical post', { exact: true })).toBeVisible();
    await expect(page.getByText('3.1%', { exact: true })).toBeVisible();
    await expect(page.getByText('Engage with it')).toBeVisible();
    for (const p of ['$180', '$540', '$90']) await expect(page.getByText(p, { exact: true })).toBeVisible();
    for (const d of ['A post on their timeline', 'Records and posts a video', 'A quote of your post, with their take']) {
      await expect(page.getByText(d)).toBeVisible();
    }
    // Reply is built but not on sale (v7.4).
    await expect(page.locator('.offers .oft .long')).toHaveText(['Post', 'Video', 'Quote post']);
    // Podcast is off by default: no row, no price.
    await expect(page.getByText('A mention on their show')).toHaveCount(0);
    await expect(page.getByText('$300', { exact: true })).toHaveCount(0);
    const book = page.getByRole('link', { name: 'Book', exact: true });
    await expect(book).toHaveCount(3);
    await expect(book.first()).toHaveAttribute('href', '/@maya_builds?book=post');

    const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
    expect(new URL(canonical!).pathname).toBe('/@maya_builds');
    const og = await page.locator('meta[property="og:image"]').first().getAttribute('content');
    expect(new URL(og!).pathname).toBe('/@maya_builds/opengraph-image');
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    const desc = await page.locator('meta[name="description"]').getAttribute('content');
    expect(desc).toBe('38.2k people see a typical post. Book a post, video, quote post or podcast mention.');

    const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
    const ld = blocks.map((b) => JSON.parse(b)).find((j) => j['@type'] === 'ProfilePage');
    expect(ld).toBeTruthy();
    expect(ld.mainEntity['@type']).toBe('Person');
    expect(ld.mainEntity.alternateName).toBe('@maya_builds');
    expect(ld.mainEntity.sameAs).toBe('https://x.com/maya_builds');
    expect(ld.mainEntity.makesOffer.map((o: { price: number }) => o.price)).toEqual([180, 540, 90]);
    expect(ld.mainEntity.makesOffer.every((o: { priceCurrency: string }) => o.priceCurrency === 'USD')).toBe(true);

    const html = await page.content();
    expect(html).not.toContain('\u2014');
  });

  test('after Podcast is turned on it shows, and a book link for an off format opens no sheet', async ({ page }) => {
    await page.goto('/@maya_builds?book=podcast');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await db((sql) => sql`update kit.creators set formats_on = '{post,video,quote,podcast}', wont_do = 'No gambling', request_rule = 'min_followers', request_min_followers = 1000 where handle_lc = 'maya_builds'`);
    await page.goto('/@maya_builds');
    await expect(page.getByText('A mention on their show')).toBeVisible();
    await expect(page.getByText('$300', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Book', exact: true })).toHaveCount(4);
    await expect(page.getByText("1,000+ followers")).toBeVisible();
    await expect(page.getByText("I don't do: No gambling")).toBeVisible();
    await db((sql) => sql`update kit.creators set formats_on = '{post,video,quote}', wont_do = null, request_rule = 'anyone', request_min_followers = null where handle_lc = 'maya_builds'`);
  });

  test('matching is case-insensitive and the canonical uses the stored handle', async ({ page }) => {
    const res = await page.goto('/@MAYA_BUILDS');
    expect(res?.status()).toBe(200);
    const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
    expect(new URL(canonical!).pathname).toBe('/@maya_builds');
  });

  test('Book opens a sheet; signed out, Continue with X comes first', async ({ page }) => {
    await page.goto('/@maya_builds');
    await page.getByRole('link', { name: 'Book', exact: true }).first().click();
    await expect(page).toHaveURL('/@maya_builds?book=post');
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('link', { name: 'Continue with X' })).toBeVisible();
    await expect(sheet.getByText(/You pay only if @maya_builds says yes\./)).toBeVisible();
    await sheet.getByRole('link', { name: 'Close' }).click();
    await expect(page).toHaveURL('/@maya_builds');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a live member renders from the DB even when the cache is old', async ({ page }) => {
    // An old profile would make lookup go to X; the member page must not.
    await db((sql) => sql`update kit.x_profiles set fetched_at = now() - interval '30 days' where handle_lc = 'devtom'`);
    const res = await page.goto('/@devtom');
    expect(res?.status()).toBe(200);
    await expect(page.getByText('$210', { exact: true })).toBeVisible();
    const fetched = await db((sql) => sql`select fetched_at < now() - interval '29 days' as old from kit.x_profiles where handle_lc = 'devtom'`);
    expect(fetched[0].old).toBe(true);
  });

  test('/u/devtom redirects to /@devtom, and the share card answers on both paths', async ({ request }) => {
    const res = await request.get('/u/devtom', { maxRedirects: 0 });
    expect(res.status()).toBe(308);
    expect(new URL(res.headers()['location'], 'http://x').pathname).toBe('/@devtom');
    for (const path of ['/@devtom/opengraph-image', '/u/devtom/opengraph-image']) {
      const img = await request.get(path, { maxRedirects: 0 });
      expect(img.status(), path).toBe(200);
      expect(img.headers()['content-type'], path).toContain('image/png');
    }
  });

  test('shows the X photo, and name and handle exactly as on X', async ({ page }) => {
    await db((sql) => sql`update kit.creators set handle = 'Maya_Builds' where handle_lc = 'maya_builds'`);
    await page.goto('/@maya_builds');
    await expect(page.locator('.cphead img.av')).toHaveAttribute('src', '/fixtures/maya_builds.png');
    await expect(page.getByText('@Maya_Builds · Building AI tools in public')).toBeVisible();
    await expect(page).toHaveTitle('Maya Chen (@Maya_Builds) on EarnKit: $180 a post');
    const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
    expect(new URL(canonical!).pathname).toBe('/@Maya_Builds');
  });

  test('a dead photo URL falls back to the initial, never a broken image', async ({ page }) => {
    await db((sql) => sql`update kit.creators set avatar_url = '/fixtures/gone.png' where handle_lc = 'devtom'`);
    await page.goto('/@devtom');
    await expect(page.locator('.cphead .av.a1')).toHaveText('T');
    await expect(page.locator('.cphead img')).toHaveCount(0);
  });
});

test.describe('not a member', () => {
  test.beforeAll(async () => {
    await seed(false);
  });

  test('shows the offer line and claim, no range or invite, and is noindex', async ({ page }) => {
    const res = await page.goto('/@maya_builds');
    expect(res?.status()).toBe(200);
    await expect(page.getByText("@maya_builds isn't on EarnKit yet. Make an offer anyway.")).toBeVisible();
    await expect(page.getByRole('link', { name: 'Claim it with' })).toBeVisible();
    await expect(page.getByText('$160–200')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Invite them' })).toHaveCount(0);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
    await expect(page).toHaveTitle(/^Make an offer to @maya_builds on EarnKit/);
    await expect(page.getByRole('link', { name: 'Book', exact: true })).toHaveCount(0);
  });

  test('an invalid, reserved or unknown handle is a 404', async ({ page }) => {
    for (const path of ['/@not-a-handle', '/@home', '/@nobody_at_all']) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
    }
  });
});
