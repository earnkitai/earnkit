import { test, expect } from '@playwright/test';
import { seed, SEED } from './helpers/seed';

test.describe.configure({ mode: 'serial' });

const PUBLIC = ['/', '/people', '/creators', '/creators/join', '/docs', '/brand', '/terms', '/privacy'];

test('sitemap lists the static pages and every live creator', async ({ request }) => {
  await seed(true);
  const res = await request.get('/sitemap.xml');
  expect(res.status()).toBe(200);
  const xml = await res.text();
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
  expect(locs).not.toContain('/people/welcome');
  for (const p of ['/', '/people', '/creators', '/creators/join', '/docs', '/brand']) expect(locs).toContain(p);
  for (const c of SEED) {
    if (c.live === false) expect(locs).not.toContain(`/@${c.handle}`);
    else expect(locs).toContain(`/@${c.handle}`);
  }
  expect(xml).toContain('<lastmod>');
});

test('robots allows the site and keeps private paths out', async ({ request }) => {
  const res = await request.get('/robots.txt');
  expect(res.status()).toBe(200);
  const txt = await res.text();
  expect(txt).toMatch(/Allow: \/\n/);
  for (const p of ['/x/', '/api/', '/claim', '/live', '/home', '/admin', '/b/']) expect(txt).toContain(`Disallow: ${p}`);
  expect(txt).toMatch(/Sitemap: https?:\/\/[^\s]+\/sitemap\.xml/);
});

test('llms.txt and llms-full.txt are plain text', async ({ request }) => {
  for (const path of ['/llms.txt', '/llms-full.txt']) {
    const res = await request.get(path);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('text/plain');
    expect(res.headers()['cache-control']).toContain('max-age=3600');
    const txt = await res.text();
    expect(txt).toContain('Founders pay creators on X to post');
    expect(txt).not.toMatch(/\bworth\b/i);
    expect(txt).not.toContain('\u2014');
  }
  const short = await (await request.get('/llms.txt')).text();
  expect(short.startsWith('# EarnKit\n')).toBe(true);
  expect(short).toMatch(/^> /m);
  expect(short).toContain('/docs');
  expect(short).toContain('/creators');
  expect(short).toContain('/brand');
  expect(short).toContain('## Calls');
  expect(short).toContain('/people');
});

test('every public page has a social card, canonical and a unique title', async ({ page }) => {
  const titles = new Set<string>();
  for (const path of PUBLIC) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    const head = page.locator('head');
    const ogImage = await head.locator('meta[property="og:image"]').first().getAttribute('content');
    expect(ogImage, path).toMatch(/^https?:\/\/.+/);
    await expect(head.locator('meta[name="twitter:card"]'), path).toHaveAttribute('content', 'summary_large_image');
    await expect(head.locator('meta[name="twitter:site"]'), path).toHaveAttribute('content', '@EarnKitAI');
    const canonical = await head.locator('link[rel="canonical"]').getAttribute('href');
    expect(canonical, path).toBeTruthy();
    expect(new URL(canonical!).pathname, path).toBe(path);
    // Metadata streams in for browsers; wait for the title rather than reading it at load.
    await expect(page, path).toHaveTitle(/EarnKit/);
    const title = await page.title();
    expect(title, path).not.toMatch(/EarnKit.*EarnKit/);
    expect(titles.has(title), `${path} title "${title}" is not unique`).toBe(false);
    titles.add(title);
  }
});

test('the site card renders a PNG', async ({ request }) => {
  for (const path of ['/opengraph-image', '/twitter-image']) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    expect(res.headers()['content-type']).toContain('image/png');
  }
});

test('home carries Organization and WebSite JSON-LD', async ({ page }) => {
  await page.goto('/');
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  const types = blocks.flatMap((b) => {
    const j = JSON.parse(b);
    return (Array.isArray(j) ? j : j['@graph'] ?? [j]).map((n: { '@type': string }) => n['@type']);
  });
  expect(types).toContain('Organization');
  expect(types).toContain('WebSite');
});

test('brand downloads are served', async ({ request }) => {
  for (const f of [
    'earnkit-brand.zip',
    'badge.svg',
    'earnkit-wordmark-ink.svg',
    'earnkit-wordmark-white.svg',
    'earnkit-mark-ink.svg',
    'earnkit-mark-white.svg',
    'earnkit-wordmark-ink-1024.png',
    'earnkit-mark-white-512.png',
  ]) {
    const res = await request.get(`/brand/${f}`);
    expect(res.status(), f).toBe(200);
  }
});

test('brand page shows the badge snippet and colours', async ({ page }) => {
  await page.goto('/brand');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText('https://earnkit.com/brand/badge.svg', { exact: false })).toBeVisible();
  await expect(page.getByText('#1F8A5B')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download everything' })).toHaveAttribute('href', '/brand/earnkit-brand.zip');
});

test('an unknown path shows the 404 page with a way home', async ({ page }) => {
  const res = await page.goto('/no-such-page-here');
  expect(res?.status()).toBe(404);
  await expect(page.getByText("This page isn't here.")).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go home' })).toHaveAttribute('href', '/');
});

test('docs has valid FAQPage JSON-LD', async ({ page }) => {
  await page.goto('/docs');
  const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
  const faq = blocks.map((b) => JSON.parse(b)).find((j) => j['@type'] === 'FAQPage');
  expect(faq).toBeTruthy();
  expect(faq['@context']).toBe('https://schema.org');
  expect(faq.mainEntity.length).toBe(12);
  for (const q of faq.mainEntity) {
    expect(q['@type']).toBe('Question');
    expect(q.name.length).toBeGreaterThan(5);
    expect(q.acceptedAnswer['@type']).toBe('Answer');
    expect(q.acceptedAnswer.text.length).toBeGreaterThan(10);
  }
  // Each question is also visible on the page.
  for (const q of faq.mainEntity) await expect(page.getByText(q.name, { exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('\u2014');
});
