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
import { NOT_A_ROUTE, TERMS_DOWN, TERMS_SLUGS_TTL_MS, config, forgetTermsSlugs, okFor, proxy, termsGate } from '../../proxy';
import ProjectTermsPage, { dynamic, generateMetadata } from '../../app/t/[slug]/page';
import { TERMS_REQUIRED, mailto } from './offer';
import HeaderDefault from '../../app/@header/default';
import TermsHeader from '../../app/@header/t/[slug]/page';
import type { Stage } from './playbook';
import { newPaymentTag } from './projects';
import { HOSTED_LINE, ITEM_TITLES, REFUND_TEXT, REFUND_TEXT_REPEATING, TERMS_UNAVAILABLE, deliveryLine, liveSlugs, refundText, dateText, priceText, readTermsRow, termsPage, termsPageBySlug, termsPageOrNull, termsText, type TermsRow } from './terms';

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
/** A GET through the proxy. The kept set of slugs is dropped first: these tests make a project and ask for its page at once. */
const get = (path: string) => {
  forgetTermsSlugs();
  return proxy(new Request(`https://earnkit.com${path}`) as never);
};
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
    // A promise of two sentences stands on its own, then the delivery sentence (D2 review).
    '4. Delivery You get: A weekly report of the mistakes in your books. Sent every Monday. Delivered within 7 days of your payment. If we will miss that, we tell you before then and offer a full refund.',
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
  // The contact is an email address only: a stored https address is no contact, so the project has no page.
  await throws404(ProjectTermsPage(params(await seed({ seller_contact: 'https://example.com/contact' }))));
  // The mailto address is built from the encoded parts; the words shown are the address as stored.
  const plus = html(await ProjectTermsPage(params(await seed({ seller_contact: 'ada+terms@example.com' }))));
  assert.match(plus, /<a href="mailto:ada%2Bterms@example\.com" rel="nofollow noopener"[^>]*>ada\+terms@example\.com<\/a>/);
  // The label takes N from the project; one day reads as one day.
  const fast = textOf(html(await ProjectTermsPage(params(await seed({ delivery_days: 1, period: 'month', currency: 'eur' })))));
  assert.ok(fast.includes('Pre-sale: charge before building, deliver in 1 day Sold by'), fast);
  assert.ok(fast.includes('within 1 day of your first payment.'), fast);
  assert.ok(fast.includes(`7. Refund policy ${REFUND_TEXT_REPEATING}`), fast);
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
  // A stored contact that is not a plain email address never becomes a link: the project has no page.
  for (const contact of ['https://evil.io/earnkit-login', 'a%0Abcc@b.co', 'ada@example.com?bcc=x@y.co', 'ada@example.com&subject=x', 'ada @example.com', 'ada@exa mple.com', 'javascript:alert(1)', 'http://example.com/contact', 'ada+"x"@example.com', 'data:text/html,x', '//evil.example', 'https://example.com/"onclick="x']) {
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
  assert.equal(priceText(4900, 'jpy', 'year'), '¥4,900, each year');
  assert.equal(priceText(499900, 'inr', 'month'), '₹4,999.00, each month');
  assert.equal(priceText(4900, 'eur', 'once'), '€49.00, once');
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
  // None of the site's marketing: the layout's author and keywords are taken off (null removes an inherited value).
  assert.deepEqual([meta.authors, meta.keywords], [null, null]);
  assert.deepEqual(meta.openGraph, { type: 'website', title: 'Ledger Lint: terms', description: 'Sold by Ada Lovelace LLC, not by EarnKit.' });
  assert.equal(JSON.stringify(meta).includes('og.png'), false);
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
  forgetTermsSlugs();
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
    'we tell you before',
    'and offer a full refund.',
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
  // Every difference from the starting text is listed for the owner.
  for (const words of ['If we will miss that, we tell you before then and offer a full refund.', 'within N days of your first payment', 'from a template we approved', 'within 30 days of your most recent payment and we will return the full amount of that payment', HOSTED_LINE]) assert.ok(tags.includes(words), `TAGS.md: ${words}`);
  assert.ok(text.includes('If we will miss that, we tell you before then and offer a full refund.'));
  assert.match(tags, /v1 serves the terms page at the path only/);
});

test('the proxy keeps the set of live slugs for 30 seconds: an unknown slug makes no read of its own, and a new project shows once the set is read again', { skip }, async () => {
  assert.equal(TERMS_SLUGS_TTL_MS, 30_000);
  const url = (slug: string) => new URL(`https://earnkit.com/t/${slug}`);
  let now = 1_000_000;
  let setReads = 0;
  let live = new Set(['ledger-lint']);
  const known = okFor(async () => {
    setReads++;
    return live as ReadonlySet<string>;
  }, TERMS_SLUGS_TTL_MS, () => now);
  const asked: string[] = [];
  const hasPage = async (slug: string) => {
    asked.push(slug);
    return true;
  };
  // Guessing slugs: each is a 404, none is read, and the set is read once.
  for (const guess of ['aaa', 'bbb', 'ccc', 'no-such-project']) assert.equal((await termsGate(url(guess), hasPage, known))?.pathname, NOT_A_ROUTE, guess);
  assert.deepEqual([asked, setReads], [[], 1]);
  // A slug in the set is still read on every request, so a change or a kill shows at once.
  assert.equal(await termsGate(url('ledger-lint'), hasPage, known), null);
  assert.equal((await termsGate(url('ledger-lint'), async () => false, known))?.pathname, NOT_A_ROUTE);
  assert.deepEqual([asked, setReads], [['ledger-lint'], 1]);
  // A project made now is not in the kept set; it shows once the 30 seconds are over.
  live = new Set(['ledger-lint', 'new-one']);
  now += TERMS_SLUGS_TTL_MS - 1;
  assert.equal((await termsGate(url('new-one'), hasPage, known))?.pathname, NOT_A_ROUTE);
  assert.equal(setReads, 1);
  now += 1;
  assert.equal(await termsGate(url('new-one'), hasPage, known), null);
  assert.deepEqual([asked, setReads], [['ledger-lint', 'new-one'], 2]);
  // A failed read of the set is the unavailable page, never a 404, and the project is not read.
  const down = async (): Promise<ReadonlySet<string>> => {
    throw new Error('db down');
  };
  const before = asked.length;
  assert.equal((await termsGate(url('ledger-lint'), hasPage, down))?.pathname, TERMS_DOWN);
  assert.equal(asked.length, before);
  // The real set: every project that is not killed, and no killed one.
  const alive = await seed();
  const killed = await seed({}, 'killed');
  const set = await liveSlugs();
  assert.deepEqual([set.has(alive), set.has(killed), set.has('no-such-project')], [true, false, false]);
  // Through the proxy itself: a project made after the set was read is a 404 until the set is read again.
  forgetTermsSlugs();
  assert.equal(rewriteOf(await proxy(new Request(`https://earnkit.com/t/${alive}`) as never)), null);
  const late = await seed();
  assert.equal(rewriteOf(await proxy(new Request(`https://earnkit.com/t/${late}`) as never)), NOT_A_ROUTE);
  assert.equal(rewriteOf(await get(`/t/${late}`)), null);
});

test('the page carries none of the site\'s chrome: no install button, no footer links, one plain line', { skip }, async () => {
  const slug = await seed();
  const markup = html(await ProjectTermsPage(params(slug)));
  for (const words of ['Get funded', 'Install', 'Add EarnKit', 'data-install', '/docs', '/programs', 'href="/"', '<nav', 'name="author"', 'og.png']) assert.equal(markup.includes(words), false, words);
  assert.equal(/<(button|form|input|img|svg|script|iframe)\b/.test(markup), false);
  // The whole footer is the one line.
  assert.equal(HOSTED_LINE, 'This page is hosted by EarnKit for the seller. EarnKit is not the seller and does not take the payment.');
  assert.equal(textOf(markup.slice(markup.indexOf('<footer'))), HOSTED_LINE);
  assert.deepEqual(markup.match(/<a [^>]*>/g)?.length, 1);
  assert.ok(textOf(markup).includes('Sold by Ada Lovelace LLC, not by EarnKit.'));
  // The page imports neither the site footer nor the install button, nor the header.
  const src = readFileSync(join(import.meta.dirname, '../../app/t/[slug]/page.tsx'), 'utf8');
  assert.equal(/import [^;]*(Footer|InstallButton|InstallLink|Header)\b/.test(src), false);
  assert.match(src, /import \{ loadTerms as load \} from '\.\/load';/);
});

test('second review, rendered: the header slot is empty only where a terms page renders; a 404, a failed read and every other path keep the site header', { skip }, async () => {
  const h = React.createElement;
  const SITE = ['<header', '<nav', 'data-install', 'Add EarnKit to your agent'];
  const slot = async (slug: string) => {
    const el = await TermsHeader(params(slug));
    return el === null ? '' : html(el);
  };
  // Every other path: the slot's default, the real header with its navigation and install button.
  const site = html(h(HeaderDefault));
  for (const words of SITE) assert.equal(site.includes(words), true, words);
  // A complete project's page: nothing at all, so nothing of the header is in the page or in its data.
  assert.equal(await slot(await seed()), '');
  // No such project, a killed one, one with a field missing, text that is no slug: EarnKit's own 404, with the header.
  for (const slug of ['typo-no-such-project', await seed({}, 'killed'), await seed({ seller_contact: null }), 'Not A Slug']) {
    const markup = await slot(slug);
    for (const words of SITE) assert.equal(markup.includes(words), true, `${slug}: ${words}`);
  }
  // The slot and the page share one loader; the layout puts the slot where the header was, and holds no header itself.
  const read = (p: string) => readFileSync(join(import.meta.dirname, p), 'utf8');
  assert.match(read('../../app/@header/t/[slug]/page.tsx'), /page === null \|\| page === 'error' \? <Header \/> : null/);
  const layout = read('../../app/layout.tsx');
  // The 404 for a path no route serves is rendered with no slot, so the layout falls back to the header there.
  assert.match(layout, /<div id="site-root">\s*\{header \?\? <NotFoundHeader \/>\}\s*<main id="content"/);
  assert.equal(/HeaderSlot/.test(layout), false);
  // The 404 page's footer is a client component: its install words are in no other page's data.
  assert.match(read('../../app/not-found.tsx'), /<NotFoundFooter \/>/);
  for (const file of ['NotFoundFooter', 'NotFoundHeader']) assert.match(read(`../../app/components/common/${file}.tsx`), /^'use client';/);
  assert.equal(/import Header\b/.test(layout), false);
});

test('D2 review: a promise of more than one sentence stands on its own in the delivery line', () => {
  const tail = 'If we will miss that, we tell you before then and offer a full refund.';
  // One sentence sits inside the line, as before.
  assert.equal(deliveryLine('A weekly report of the mistakes in your books.', 7, false), `You get A weekly report of the mistakes in your books within 7 days of your payment. ${tail}`);
  assert.equal(deliveryLine('A faster site in a week!', 1, false), `You get A faster site in a week within 1 day of your payment. ${tail}`);
  // A version number or a decimal is no sentence break.
  assert.equal(deliveryLine('Version 2.0 of the report', 7, false), `You get Version 2.0 of the report within 7 days of your payment. ${tail}`);
  // Two sentences, on one line or two: the promise first, whole, then when.
  const two = `You get: A weekly report. Sent every Monday. Delivered within 7 days of your payment. ${tail}`;
  assert.equal(deliveryLine('A weekly report. Sent every Monday.', 7, false), two);
  assert.equal(deliveryLine('A weekly report.\nSent every Monday', 7, false), two);
  assert.equal(deliveryLine('Is your site slow? We fix it!', 5, false), `You get: Is your site slow? We fix it! Delivered within 5 days of your payment. ${tail}`);
  assert.equal(deliveryLine('A report. And a call.', 3, true), `You get: A report. And a call. Delivered within 3 days of your first payment. ${tail}`);
  // On the page.
  const page = termsPage({ ...FULL, promise: 'A weekly report. Sent every Monday.' })!;
  assert.deepEqual(page.items[3].lines, [two]);
  assert.equal(/Monday within|\.\./.test(termsText(page)), false);
});

test('the page\'s sentences: no second full stop, one day, and a repeating price', () => {
  const textFor = (over: Partial<TermsRow>) => termsText(termsPage({ ...FULL, ...over })!);
  // A promise that ends "!" or "?" keeps it and gets no full stop after it.
  const loud = textFor({ promise: 'A faster site in a week!' });
  assert.ok(loud.includes('You get: A faster site in a week! Price: $49.00, once, charged through Stripe.'), loud);
  assert.equal(/[!?]\./.test(loud), false, loud);
  assert.ok(loud.includes('You get A faster site in a week within 7 days of your payment. If we will miss that, we tell you before then and offer a full refund.'), loud);
  const asks = textFor({ promise: 'Is your site slow? We fix it' });
  assert.ok(asks.includes('You get: Is your site slow? We fix it. Price:'), asks);
  assert.ok(textFor({ promise: 'Done yet?' }).includes('You get: Done yet? Price:'));
  assert.ok(textFor({ promise: 'A report...' }).includes('You get: A report. Price:'));
  assert.equal(/\.\./.test(textFor({ promise: 'A report.' })), false);
  // One day.
  const fast = textFor({ delivery_days: 1 });
  assert.ok(fast.includes('deliver in 1 day') && fast.includes('within 1 day of your payment.'), fast);
  assert.equal(/1 days/.test(fast), false);
  assert.ok(textFor({ delivery_days: 30 }).includes('within 30 days of your payment.'));
  // A single payment: the playbook's refund text, unchanged.
  assert.equal(refundText('once'), REFUND_TEXT);
  assert.ok(textFor({}).includes(REFUND_TEXT));
  // A repeating price: each month or year, the first payment starts delivery, the refund covers the most recent one.
  for (const [period, each] of [['month', 'each month'], ['year', 'each year']] as const) {
    const t = textFor({ period });
    assert.ok(t.includes(`$49.00, ${each}, charged through Stripe.`), t);
    assert.ok(t.includes('within 7 days of your first payment.'), t);
    assert.ok(t.includes("reply 'refund' within 30 days of your most recent payment and we will return the full amount of that payment to the card you paid with."), t);
    assert.equal(t.includes(REFUND_TEXT), false);
    assert.equal(refundText(period), REFUND_TEXT_REPEATING);
  }
  assert.ok(textFor({ governing_law: 'England and Wales' }).includes('The law of England and Wales applies. Dated 9 December 2026.'));
  assert.equal(mailto('ada.l+terms@mail.example.co'), 'mailto:ada.l%2Bterms@mail.example.co');
});
