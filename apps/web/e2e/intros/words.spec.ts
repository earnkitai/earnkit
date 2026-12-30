import { expect, test, type APIRequestContext } from '@playwright/test';
import { db } from '../helpers/booking';
import { look } from '../helpers/look';
import { button, clean, link, title } from './helpers';

// What assistants, search engines and the pages say while intros are on.

test.beforeEach(clean);

const rpc = async (request: APIRequestContext, method: string, params: object = {}) =>
  (await (await request.post('/mcp', { headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, data: { jsonrpc: '2.0', id: 1, method, params } })).json()).result;

test('get_intro end to end: a link, the answers in it, and nothing stored until the person sends it', async ({ page, request }) => {
  const hello = await rpc(request, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  expect(hello.instructions).toContain('get_intro');
  expect((await rpc(request, 'tools/list')).tools.map((t: { name: string }) => t.name)).toEqual(['get_intro', 'find_creators']);
  const out = await rpc(request, 'tools/call', { name: 'get_intro', arguments: { meet: ['Developers', 'people who run indie shops'], kind: 'Startup founder', builds: 'security', needs: ['a design tool'] } });
  const { url } = out.structuredContent;
  expect(out.content[0].text).toContain(url);
  const rows = () => db(async (sql) => (await sql`select (select count(*) from kit.intro_people)::int + (select count(*) from kit.intros)::int + (select count(*) from kit.intro_emails)::int as n`)[0].n);
  expect(await rows()).toBe(0);

  await page.goto(url);
  await title(page, 'Last step');
  await expect(page.locator('.itold')).toContainText('Developers, people who run indie shops');
  await expect(page.locator('.itold')).toContainText('Startup founder');
  await look(page, 'intro-from-link');
  expect(await rows()).toBe(0);
  await button(page, 'Change').click();
  await title(page, 'Who would you love to meet?');
  expect(new URL(page.url()).search).not.toContain('meet=');
  // Asked for nothing we know: an error for the assistant, not a link.
  expect((await rpc(request, 'tools/call', { name: 'get_intro', arguments: { meet: [] } })).isError).toBe(true);
});

test('docs, terms, privacy and the files for assistants sell intros, and no calls', async ({ page }) => {
  await page.goto('/docs');
  await title(page, 'Docs');
  await expect(page.locator('main h2').first()).toHaveText('Intros');
  await expect(page.locator('main')).toContainText('Calls booked before');
  await look(page, 'docs');
  for (const [path, words] of [
    ['/terms', ['$400', 'Nobody is promised a customer', '5 to 10 business days', 'first refund goes out without us having a look', 'they have 3 days to answer']],
    ['/privacy', ['Stripe', 'Resend', 'Anthropic', 'Show me on EarnKit', 'Stop these emails', 'they are in its address']],
    ['/llms.txt', ['$400', 'get_intro']],
    ['/llms-full.txt', ['## Intros', 'get_intro']],
  ] as const) {
    const res = await page.goto(path);
    expect(res!.status(), path).toBe(200);
    for (const w of words) expect(await page.locator('body').innerText(), path).toContain(w);
    if (!path.endsWith('.txt')) await look(page, path.slice(1));
  }
});

test('titles, cards and structured data say intros, and pages that sold calls lead home', async ({ page }) => {
  for (const path of ['/docs', '/terms']) {
    await page.goto(path);
    await expect(page.locator('meta[property="og:image"]').first()).toHaveAttribute('content', /\/intro\/opengraph-image/);
    expect(await page.locator('script[type="application/ld+json"]').first().textContent()).toContain('people who already want what you make');
  }
  for (const path of ['/people', '/calls/start']) {
    await page.goto(path);
    expect(new URL(page.url()).pathname, path).toBe('/');
  }
  const map = await (await page.request.get('/sitemap.xml')).text();
  expect(map).toContain('/intro<');
  expect(map).not.toMatch(/\/people|\/calls|\/admin/);
  await expect(link(page, 'Docs').first()).toBeVisible();
});
