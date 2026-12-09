/**
 * Brain v1 C2: the terms page (/t/<slug>). The seven legal items render from the project's fields with no
 * placeholder left; a slug with no page is a true 404 (the proxy's rewrite, and the page's own notFound()); a failed
 * read is the unavailable page; and everything a founder supplied is text.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import * as React from 'react';
import { sql } from '../v5/db';
import { allowOf } from '../v5/route-methods';
import { NOT_A_ROUTE, TERMS_DOWN, config, proxy, termsGate } from '../../proxy';
import ProjectTermsPage, { dynamic, generateMetadata } from '../../app/t/[slug]/page';
import { TERMS_REQUIRED } from './offer';
import type { Stage } from './playbook';
import { newPaymentTag } from './projects';
import { ITEM_TITLES, REFUND_TEXT, TERMS_UNAVAILABLE, dateText, priceText, readTermsRow, termsPage, termsPageBySlug, termsPageOrNull, termsText, type TermsRow } from './terms';

// tsx compiles the components without the automatic JSX runtime, so they need React in scope.
(globalThis as { React?: typeof React }).React = React;

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
/** The words a visitor reads, entities decoded. */
const textOf = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
const params = (slug: string) => ({ params: Promise.resolve({ slug }) });
/** The page's notFound(): Next's 404 signal, thrown. */
const throws404 = async (p: Promise<unknown>) => assert.rejects(p, (e: { digest?: string }) => e.digest === 'NEXT_HTTP_ERROR_FALLBACK;404');
const get = (path: string) => proxy(new Request(`https://earnkit.com${path}`) as never);
/** Where the proxy rewrote a request to, or null when it let it through. */
const rewriteOf = (r: Response): string | null => {
  const to = r.headers.get('x-middleware-rewrite');
  return to === null ? null : new URL(to).pathname;
};

const SET_AT = new Date('2026-12-09T12:00:00Z');
const FULL: TermsRow = {
  slug: 'ledger-lint',
  stage: 'validate',
  product_name: 'Ledger Lint',
  promise: 'A weekly report of the mistakes in your books.\nSent every Monday.',
  price_cents: 4900,
  currency: 'usd',
  period: 'once',
  delivery_days: 7,
  seller_legal_name: 'Ada Lovelace LLC',
  seller_country: 'United States',
  seller_contact: 'ada@example.com',
  governing_law: 'the State of Delaware, USA',
  offer_set_at: SET_AT,
  created_at: new Date('2026-12-01T00:00:00Z'),
};

let n = 0;
/** A project row as `offer_set` would leave it, with `over` on top; the slug is unique to the call. */
async function seed(over: Partial<TermsRow> & { payment_link_url?: string } = {}, stage: Stage = 'validate'): Promise<string> {
  n++;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${940000 + n}, ${'brain-terms-' + n}) RETURNING id`;
  const { created_at: _c, ...row } = { ...FULL, slug: `terms-page-${n}`, stage, ...over };
  void _c;
  const db = sql();
  await db`INSERT INTO brain_projects ${db({ builder_id: b.id as number, payment_tag: newPaymentTag(), ...row })}`;
  return row.slug;
}

test('terms page renders all seven items and no placeholder', { skip }, async () => {
  const slug = await seed({ payment_link_url: 'https://buy.stripe.com/test_abc123' });
  const markup = html(await ProjectTermsPage(params(slug)));
  const main = markup.slice(0, markup.indexOf('<footer'));
  const text = textOf(main);
  // The seven items, numbered, in the playbook's order.
  assert.deepEqual([...ITEM_TITLES], ['Seller', 'What is sold', 'Price', 'Delivery', 'Terms', 'Privacy', 'Refund policy']);
  assert.deepEqual([...main.matchAll(/<h2[^>]*>([^<]*(?:<!-- -->[^<]*)*)<\/h2>/g)].map((m) => m[1].replace(/<!-- -->/g, '')), ITEM_TITLES.map((t, i) => `${i + 1}. ${t}`));
  assert.equal((main.match(/<h1/g) ?? []).length, 1);
  assert.match(main, /<h1[^>]*>Ledger Lint<\/h1>/);
  for (const words of [
    'Pre-sale: charge before building, deliver in 7 days',
    'Sold by Ada Lovelace LLC, not by EarnKit.',
    'Terms last set on 9 December 2026.',
    '1. Seller Ada Lovelace LLC, United States. Contact: ada@example.com',
    '2. What is sold Ledger Lint. A weekly report of the mistakes in your books. Sent every Monday.',
    '3. Price $49.00, once, charged through Stripe.',
    '4. Delivery You get Ledger Lint within 7 days of your payment. If we will miss that date, we tell you before it and offer a full refund.',
    '5. Terms Ledger Lint is sold by Ada Lovelace LLC, United States. Contact: ada@example.com. By paying you agree to these terms. You get: A weekly report of the mistakes in your books. Sent every Monday. Price: $49.00, once, charged through Stripe.',
    'It is for your own use; do not resell or misuse it. It is provided as is. As far as the law allows, our liability is limited to the amount you paid.',
    'The law of the State of Delaware, USA applies. Dated 9 December 2026.',
    '6. Privacy To deliver Ledger Lint we keep your name, your contact and what you send us. Stripe handles your card; we never see the full number.',
    'every message we send you was written from a template we approved. We do not sell your data. Write to ada@example.com to see or delete it; we answer within 30 days.',
    `7. Refund policy ${REFUND_TEXT}`,
  ])
    assert.ok(text.includes(words), `${words}\n---\n${text}`);
  // No placeholder, in the built text or the rendered page; no em dash.
  const page = (await termsPageBySlug(slug))!;
  assert.equal(/[[\]]/.test(termsText(page)), false);
  assert.equal(/[[\]]/.test(text), false, text);
  assert.equal(/[—–]/.test(text), false);
  // No pay button and no sales copy: the payment link is nowhere, and the one link above the footer is the contact.
  assert.equal(markup.includes('buy.stripe.com'), false);
  assert.equal(/<(button|form|input)\b/.test(main), false);
  assert.deepEqual(main.match(/<a [^>]*>/g), ['<a href="mailto:ada@example.com" rel="nofollow noopener" class="underline underline-offset-4 hover:text-s-text">']);
  // An https contact is linked as it was stored.
  const web = html(await ProjectTermsPage(params(await seed({ seller_contact: 'https://example.com/contact' }))));
  assert.match(web, /<a href="https:\/\/example\.com\/contact" rel="nofollow noopener"[^>]*>https:\/\/example\.com\/contact<\/a>/);
  // The label takes N from the project; one day reads as one day.
  const fast = textOf(html(await ProjectTermsPage(params(await seed({ delivery_days: 1, period: 'month', currency: 'eur' })))));
  assert.ok(fast.includes('Pre-sale: charge before building, deliver in 1 day Sold by'), fast);
  assert.ok(fast.includes('within 1 day of your payment'));
  assert.ok(fast.includes('3. Price €49.00, each month, charged through Stripe.'), fast);
  // The proxy lets a slug with a page through, on GET and HEAD.
  assert.equal(rewriteOf(await get(`/t/${slug}`)), null);
  assert.equal((await get(`/t/${slug}`)).headers.get('x-middleware-next'), '1');
  // Per request: never built ahead, never cached.
  assert.equal(dynamic, 'force-dynamic');
});

test('terms page with a missing field returns 404', { skip }, async () => {
  for (const field of TERMS_REQUIRED.filter((f) => f !== 'delivery_days')) {
    const slug = await seed({ [field]: null });
    // The real 404: the proxy rewrites the path to one no route serves, so the site's 404 page renders with status 404.
    assert.equal(rewriteOf(await get(`/t/${slug}`)), NOT_A_ROUTE, field);
    // The page's own answer, should a request reach it, and its metadata.
    await throws404(ProjectTermsPage(params(slug)));
    const meta = await generateMetadata(params(slug));
    assert.match(String(meta.title), /Not found · EarnKit/);
    assert.equal((meta.robots as { index?: boolean }).index, false);
    assert.equal(await termsPageBySlug(slug), null);
  }
  // A project that only has an idea: nothing set at all.
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (949999, 'brain-terms-bare') RETURNING id`;
  await sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, idea_raw) VALUES (${b.id}, 'terms-page-bare', ${newPaymentTag()}, 'intake', 'An idea') `;
  assert.equal(rewriteOf(await get('/t/terms-page-bare')), NOT_A_ROUTE);
  await throws404(ProjectTermsPage(params('terms-page-bare')));
});

test('each single missing field gives null, and so does an empty one', () => {
  assert.ok(termsPage(FULL));
  assert.deepEqual([...TERMS_REQUIRED], ['product_name', 'promise', 'price_cents', 'currency', 'delivery_days', 'seller_legal_name', 'seller_country', 'seller_contact', 'governing_law']);
  for (const field of TERMS_REQUIRED) {
    assert.equal(termsPage({ ...FULL, [field]: null }), null, field);
    if (typeof FULL[field] === 'string') assert.equal(termsPage({ ...FULL, [field]: '' }), null, `${field} empty`);
  }
  // The date falls back to the project's own when no offer_set stamped one.
  assert.equal(termsPage({ ...FULL, offer_set_at: null })!.dated, 'Terms last set on 1 December 2026.');
  assert.equal(dateText(new Date('2026-12-09T23:59:59Z')), '9 December 2026');
});

test('a placeholder left in the text makes the builder throw, and the route reads that as no page', () => {
  for (const field of ['product_name', 'promise', 'seller_legal_name', 'seller_country', 'governing_law'] as const) {
    assert.throws(() => termsPage({ ...FULL, [field]: `${FULL[field]} [date]` }), /a placeholder is left/, field);
    assert.equal(termsPageOrNull({ ...FULL, [field]: '[seller legal name]' }), null, field);
  }
  // A contact with one is no contact at all.
  assert.equal(termsPage({ ...FULL, seller_contact: '[contact]' }), null);
  assert.equal(termsPageOrNull(null), null);
});

test('a killed project is 404', { skip }, async () => {
  assert.equal(termsPage({ ...FULL, stage: 'killed' }), null);
  const slug = await seed({}, 'killed');
  assert.equal(rewriteOf(await get(`/t/${slug}`)), NOT_A_ROUTE);
  await throws404(ProjectTermsPage(params(slug)));
  assert.match(String((await generateMetadata(params(slug))).title), /Not found/);
  // Every other stage with the fields set has a page.
  for (const stage of ['discover', 'intake', 'validate', 'build', 'sell', 'deliver'] as const) assert.ok(termsPage({ ...FULL, stage }), stage);
  // Killed after it was live: gone on the next request, nothing is kept.
  const live = await seed();
  assert.equal(rewriteOf(await get(`/t/${live}`)), null);
  await sql()`UPDATE brain_projects SET stage = 'killed' WHERE slug = ${live}`;
  assert.equal(rewriteOf(await get(`/t/${live}`)), NOT_A_ROUTE);
});

test('an unknown and a malformed slug are 404, and a malformed one makes no query', { skip }, async () => {
  const slug = await seed();
  assert.equal(rewriteOf(await get('/t/no-such-project')), NOT_A_ROUTE);
  await throws404(ProjectTermsPage(params('no-such-project')));
  const noDb = (() => {
    throw new Error('a malformed slug must not be read');
  }) as never;
  for (const bad of ['-lead', 'trail-', 'under_score', 'a b', 'a%20b', '%00', "x'--", 'ü', 'a'.repeat(64), ` ${slug}`, slug.toUpperCase()]) {
    assert.equal(await readTermsRow(bad, noDb), null, bad);
    assert.equal(await readTermsRow(decodeURIComponent(bad), noDb), null, bad);
    await throws404(ProjectTermsPage(params(bad)));
    assert.match(String((await generateMetadata(params(bad))).title), /Not found/);
  }
  for (const path of ['/t/-lead', '/t/under_score', '/t/a%20b', '/t/%00', `/t/${'a'.repeat(64)}`]) assert.equal(rewriteOf(await get(path)), NOT_A_ROUTE, path);
  // A last part with a dot never reaches the proxy (the matcher leaves file names out): the page's own notFound() answers.
  for (const bad of ['a.b', `${slug}.html`]) await throws404(ProjectTermsPage(params(bad)));
  // A path with an upper-case letter is the site's usual 308 to its lower-case form; slugs are stored lower-case.
  const before = process.env.EARNKIT_URL;
  process.env.EARNKIT_URL = 'https://earnkit.com';
  try {
    const up = await get(`/t/${slug.toUpperCase()}`);
    assert.deepEqual([up.status, up.headers.get('location')], [308, `https://earnkit.com/t/${slug}`]);
  } finally {
    if (before === undefined) delete process.env.EARNKIT_URL;
    else process.env.EARNKIT_URL = before;
  }
  // Only /t/<slug> is gated: /t alone and a deeper path are no route at all, and other paths are untouched.
  const yes = async () => true;
  const no = async () => false;
  for (const path of ['/t', '/t/', `/t/${slug}/more`, '/terms', '/docs', '/programs/x']) assert.equal(await termsGate(new URL(`https://earnkit.com${path}`), no), null, path);
  assert.equal(await termsGate(new URL(`https://earnkit.com/t/${slug}`), yes), null);
  assert.equal((await termsGate(new URL(`https://earnkit.com/t/${slug}`), no))?.pathname, NOT_A_ROUTE);
});

test('a failed read shows the unavailable page: never a 404 and never an error', { skip }, async () => {
  const down = async (): Promise<boolean> => {
    throw new Error('db down');
  };
  assert.equal((await termsGate(new URL('https://earnkit.com/t/ledger-lint'), down))?.pathname, TERMS_DOWN);
  assert.equal(TERMS_DOWN, '/terms-unavailable');
  const page = await import('../../app/terms-unavailable/page');
  assert.equal(page.dynamic, 'force-dynamic');
  assert.deepEqual(page.metadata.robots, { index: false, follow: false });
  assert.ok(textOf(html(page.default())).startsWith(`${TERMS_UNAVAILABLE} EarnKit home`));
  assert.equal(allowOf(TERMS_DOWN), 'GET, HEAD');
  // A read that throws is passed on by the reader, so the gate and the page can tell it from "no page".
  const broken = (() => {
    throw new Error('db down');
  }) as never;
  await assert.rejects(termsPageBySlug('ledger-lint', broken), /db down/);
  // The page's own catch: the panel, not a throw.
  const src = readFileSync(join(import.meta.dirname, '../../app/t/[slug]/page.tsx'), 'utf8');
  assert.match(src, /if \(page === 'error'\) return <Unavailable text=\{TERMS_UNAVAILABLE\} \/>;/);
  assert.equal(/dangerouslySetInnerHTML/.test(src), false);
});

test('founder text with HTML characters is rendered escaped', { skip }, async () => {
  // offer_set refuses these; a row that holds them anyway (written some other way) still renders as text.
  const slug = await seed({
    product_name: 'Ledger <script>alert(1)</script>',
    promise: 'A report & <img src=x onerror=alert(2)> "each" week',
    seller_legal_name: "Ada's <b>LLC</b>",
    seller_country: '<i>Nowhere</i>',
    governing_law: 'the law of <a href="https://evil.example">here</a>',
  });
  const markup = html(await ProjectTermsPage(params(slug)));
  const main = markup.slice(0, markup.indexOf('<footer'));
  for (const raw of ['<script', '<img', '<b>', '<i>', 'href="https://evil.example"', 'onerror=alert(2)>']) assert.equal(main.includes(raw), false, raw);
  for (const escaped of ['Ledger &lt;script&gt;alert(1)&lt;/script&gt;', '&lt;img src=x onerror=alert(2)&gt;', 'Ada&#x27;s &lt;b&gt;LLC&lt;/b&gt;', '&lt;i&gt;Nowhere&lt;/i&gt;', '&lt;a href=&quot;https://evil.example&quot;&gt;here&lt;/a&gt;'])
    assert.ok(main.includes(escaped), escaped);
  // Still one link, the contact.
  assert.deepEqual((main.match(/<a [^>]*>/g) ?? []).map((l) => l.slice(0, 35)), ['<a href="mailto:ada@example.com" re']);
  // A stored contact that is not an email or https address never becomes a link: the project has no page.
  for (const contact of ['javascript:alert(1)', 'http://example.com/contact', 'ada+"x"@example.com', 'data:text/html,x', '//evil.example', 'https://example.com/"onclick="x']) {
    assert.equal(termsPage({ ...FULL, seller_contact: contact }), null, contact);
    await throws404(ProjectTermsPage(params(await seed({ seller_contact: contact }))));
  }
  assert.ok(textOf(main).includes('Ledger <script>alert(1)</script>'));
  // The title carries the name as text too (Next escapes metadata).
  assert.equal((await generateMetadata(params(slug))).title, 'Ledger <script>alert(1)</script>: terms');
});

test('the price formats for usd once, eur month, and the rest', () => {
  assert.equal(priceText(4900, 'usd', 'once'), '$49.00, once');
  assert.equal(priceText(4900, 'eur', 'month'), '€49.00, each month');
  assert.equal(priceText(120000, 'gbp', 'year'), '£1,200.00, each year');
  assert.equal(priceText(50, 'usd', 'once'), '$0.50, once');
  // A currency with no minor unit is counted in whole units, as Stripe counts it.
  assert.equal(priceText(4900, 'jpy', 'once'), '¥4,900, once');
  // A code Intl has no sign for still prints, with the code.
  assert.match(priceText(4900, 'zzz', 'once'), /^ZZZ\s?49\.00, once$/);
});

test('the page metadata is noindex, and the card is the seller\'s, not EarnKit\'s', { skip }, async () => {
  const slug = await seed();
  const meta = await generateMetadata(params(slug));
  assert.deepEqual(meta.robots, { index: false, follow: false });
  assert.equal(meta.title, 'Ledger Lint: terms');
  assert.equal(meta.description, 'Sold by Ada Lovelace LLC, not by EarnKit.');
  assert.equal(meta.alternates, undefined);
  assert.equal(JSON.stringify(meta).includes('Get funded'), false);
  // Not in the sitemap: no /t path is listed.
  const sitemap = readFileSync(join(import.meta.dirname, '../../app/sitemap.ts'), 'utf8');
  assert.equal(/['"`/]t\//.test(sitemap), false);
});

test('the proxy answers a POST to /t/<slug> with 405', { skip }, async () => {
  const slug = await seed();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const r = await proxy(new Request(`https://earnkit.com/t/${slug}`, { method }) as never);
    assert.equal(r.status, 405, method);
    assert.equal(r.headers.get('allow'), 'GET, HEAD', method);
    assert.deepEqual(await r.json(), { error: 'method_not_allowed' });
  }
  assert.equal(allowOf(`/t/${slug}`), 'GET, HEAD');
  // An unknown slug's POST is 405 too: the method is answered before the project is read.
  assert.equal((await proxy(new Request('https://earnkit.com/t/no-such-project', { method: 'POST' }) as never)).status, 405);
  assert.equal((await proxy(new Request(`https://earnkit.com/t/${slug}`, { method: 'HEAD' }) as never)).status, 200);
  // The page entry of the matcher takes /t/<slug>, so the proxy sees it; no host is rewritten (path only in v1).
  const pages = config.matcher[5];
  assert.match(pages, /^\/\(\(\?!_next/);
  const src = readFileSync(join(import.meta.dirname, '../../proxy.ts'), 'utf8');
  assert.equal(/headers\.get\('host'\)|\.hostname|\.host\b/.test(src), false);
});

test('the fixed sentences of the page are the playbook\'s own (offer.md), and the playbook names the path', () => {
  const offer = readFileSync(join(import.meta.dirname, 'playbook/offer.md'), 'utf8');
  const text = termsText(termsPage(FULL)!);
  assert.ok(offer.includes(`"${REFUND_TEXT}"`));
  for (const words of [
    'By paying you agree to these terms.',
    'It is for your own use; do not resell or misuse it. It is provided as is. As far as the law allows, our liability is limited to the amount you paid.',
    'we keep your name, your contact and what you send us. Stripe handles your card; we never see the full number.',
    'We do not sell your data.',
    'we answer within 30 days.',
    'If we will miss that date, we tell you before it and offer a full refund.',
  ]) {
    assert.ok(offer.includes(words), `offer.md: ${words}`);
    assert.ok(text.includes(words), `page: ${words}`);
  }
  for (const file of ['offer.md', 'build.md', 'money.md', 'README.md', 'sell.md', 'validate.md', 'defaults.md', 'intake.md', 'measure.md']) {
    const md = readFileSync(join(import.meta.dirname, 'playbook', file), 'utf8');
    assert.equal(md.includes('<slug>.earnkit.com'), false, file);
  }
  assert.ok(offer.includes('a minimal hosted page at `earnkit.com/t/<slug>`'));
  const tags = readFileSync(join(import.meta.dirname, 'playbook/TAGS.md'), 'utf8');
  assert.match(tags, /within N days of your payment/);
  assert.match(tags, /v1 serves the terms page at the path only/);
});
