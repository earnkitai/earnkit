/**
 * Site v1, "Earn your first dollar": the home page at /, the grants landing at /grants, and what search engines,
 * answer engines and agents read (docs/design-docs-and-implementation-plans/site-v1-design.md). Pinned on
 * server-rendered HTML, with no browser and no script run.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import * as React from 'react';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from './db';
import { ONE_LINE } from './site-copy';
import { ART_CREDIT, CTA_INSTALL, FOOT_CTA } from './footer-words';
import { heroTitle } from './proof-copy';
import { LLMS_TEXT } from './llms';
import * as copy from './home-copy';
import Home, { metadata as homeMetadata } from '../../app/page';
import HomeHeader from '../../app/@header/page';
import FirstDollar, { CLOSE_SIZES, CLOSE_SRCSET, HERO_SIZES, HERO_SRCSET } from '../../app/components/home/FirstDollar';
import HomeView from '../../app/HomeView';
import Header from '../../app/components/common/Header';
import SchemaOrg from '../../app/components/ui/SchemaOrg';
import { metadata as grantsMetadata, revalidate as grantsRevalidate } from '../../app/grants/page';
import { GRANTS_TITLE, HOME_IMAGE, SITE_METADATA } from '../../app/lib/meta';
import sitemap from '../../app/sitemap';
import StartPage, { metadata as startMetadata } from '../../app/docs/start/page';
import DocsPage from '../../app/docs/page';

// tsx compiles the components without the automatic JSX runtime, so they need React in scope.
(globalThis as { React?: typeof React }).React = React;
after(() => sql().end());

const FRONTEND = join(import.meta.dirname, '..', '..');
const read = (f: string) => readFileSync(join(FRONTEND, f), 'utf8');
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
/** The words a visitor reads: no scripts, styles or tags. */
const textOf = (markup: string) =>
  markup
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
const HOME = html(Home());
const blocks = (markup: string) => [...markup.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);

test('the home page says every word of the copy sheet, and nothing else', () => {
  // The mock's "Every word on the page" table, block by block, in page order.
  assert.equal(
    textOf(HOME),
    [
      'Docs', 'Start earning',
      'Earn your first dollar.', 'An AI team that finds the idea, builds it and sells it with you.', 'Start earning',
      'Backed by',
      'Find', 'What people will pay for.', 'Build', 'The smallest version of it.', 'Sell', 'To the first people who need it.',
      'Ready when you are.', 'Start earning',
      // Docs is the footer's phone-only link (display: none on a wide screen, where the nav has the Docs pill).
      'Tokenfi Inc.', 'Docs', 'Terms', 'X', 'LinkedIn',
      // The phone's pinned button, last in the page; on a wide screen it is not rendered (display: none).
      'Start earning',
    ].join(' '),
  );
  // The nav's logo is the EarnKit wordmark, named for a screen reader.
  assert.match(HOME, /<nav class="fd-nav" aria-label="Main"><svg[^>]*role="img" aria-label="EarnKit"/);
  assert.ok(!HOME.includes('—'), 'no em dash');
  assert.ok(!/\p{Extended_Pictographic}/u.test(textOf(HOME)), 'no emoji');
});

test('the blocks come in order: hero, Backed by, the three steps, the closing scene, the footer', () => {
  const at = ['class="fd-hero"', 'class="fd-backed"', 'class="fd-steps"', 'class="fd-close"', 'class="fd-foot"'].map((c) => HOME.indexOf(c));
  assert.ok(at.every((i) => i >= 0), String(at));
  assert.deepEqual([...at].sort((a, b) => a - b), at);
});

test('one h1; h2 for the three step names and the closing line; nav, footer and the lists', () => {
  assert.deepEqual([...HOME.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)].map((m) => m[1]), ['Earn your first dollar.']);
  assert.deepEqual([...HOME.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((m) => m[1]), ['Find', 'Build', 'Sell', 'Ready when you are.']);
  assert.equal((HOME.match(/<h[3-6]/g) ?? []).length, 0);
  assert.equal((HOME.match(/<nav /g) ?? []).length, 2, 'the main nav and the footer nav');
  assert.equal((HOME.match(/<footer /g) ?? []).length, 1);
  // The page renders inside the layout's one <main id="content">, so it writes none of its own.
  assert.equal((HOME.match(/<main/g) ?? []).length, 0);
  assert.ok(read('app/layout.tsx').includes('<main id="content"'));
  assert.match(HOME, /<ol role="list" class="fd-steps">(<li class="fd-step fd-step-(find|build|sell)">[\s\S]*?<\/li>){3}<\/ol>/);
  assert.match(HOME, /<section class="fd-hero" aria-labelledby="fd-title">/);
  assert.match(HOME, /<h1 id="fd-title">/);
});

test('every Start earning button goes to START_URL with rel="noopener"; Docs goes to /docs', () => {
  assert.equal(copy.START_URL, 'https://x.com/jenilt');
  const starts = [...HOME.matchAll(/<a href="([^"]*)" rel="([^"]*)" class="fd-btn[^"]*">Start earning<svg/g)];
  // The nav, the hero, the closing scene, and the phone's pinned copy.
  assert.deepEqual(starts.map((m) => [m[1], m[2]]), Array(4).fill([copy.START_URL, 'noopener']));
  assert.equal(HOME.split(copy.START_URL).length - 1, 4, 'the constant feeds the buttons and nothing else');
  assert.equal(HOME.split('Start earning').length - 1, 4);
  assert.match(HOME, /<a class="fd-glass" href="\/docs">Docs<\/a>/);
  // The arrow: the owner's values (14px in the small button, 16px in the big one, set in home.css).
  assert.equal((HOME.match(/<path d="M6 3\.5 10\.5 8 6 12\.5" stroke="currentColor" stroke-width="1\.8" stroke-linecap="round" stroke-linejoin="round"/g) ?? []).length, 4);
});

test('on a phone Start earning is pinned to the bottom of the screen, once: the closing scene\'s own button gives way', () => {
  // A real link, last in the page, so it is the last tab stop; CSS alone shows it.
  assert.match(HOME, /<\/footer><a href="https:\/\/x\.com\/jenilt" rel="noopener" class="fd-btn fd-btn-big fd-pin">Start earning<svg[^>]*>.*?<\/svg><\/a><\/div>$/);
  assert.match(HOME, /<h2 id="fd-close-title">Ready when you are\.<\/h2><a href="[^"]*" rel="noopener" class="fd-btn fd-btn-big fd-close-btn">/);
  const css = read('app/home.css');
  const [wide, phone] = [css.slice(0, css.indexOf('@media (max-width: 860px)')), css.slice(css.indexOf('@media (max-width: 860px)'), css.indexOf('@media (prefers-reduced-motion: reduce)'))];
  // Off on a wide screen: display none takes it out of the page, the tab order and a screen reader.
  assert.match(wide, /\.fd-pin \{\s*display: none;/);
  assert.ok(!wide.includes('.fd-close-btn'), 'the closing button shows on a wide screen');
  assert.match(phone, /\.fd-pin \{\s*display: inline-flex;\s*position: fixed;[^}]*bottom: calc\(16px \+ env\(safe-area-inset-bottom, 0px\)\);[^}]*margin: 0 auto;/);
  assert.match(phone, /\.fd-close-btn \{\s*display: none;/);
  // The footer links are never under it: the page ends 100px (plus the home bar) below the footer, the pill needs 72px.
  assert.match(phone, /\.fd-site \{\s*padding: 12px 12px calc\(100px \+ env\(safe-area-inset-bottom, 0px\)\);/);
  // A short screen (640px and under): the pinned button goes and the closing scene's own comes back.
  const short = css.slice(css.indexOf('@media (max-width: 860px) and (max-height: 640px)'), css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(short, /\.fd-pin \{\s*display: none;\s*\}\s*\.fd-close-btn \{\s*display: inline-flex;/);
  assert.match(short, /\.fd-site \{\s*padding-bottom: 12px;/);
});

test('the footer: Tokenfi Inc., then Terms, X and LinkedIn with their exact addresses; Docs first on a phone only; no Privacy', () => {
  const foot = /<footer class="fd-foot">([\s\S]*)<\/footer>/.exec(HOME)![1];
  assert.match(foot, /^<span>Tokenfi Inc\.<\/span><nav aria-label="Footer">/);
  assert.deepEqual(
    [...foot.matchAll(/<a href="([^"]*)"( rel="([^"]*)")?( class="([^"]*)")?>([^<]*)<\/a>/g)].map((m) => [m[6], m[1], m[3] ?? null, m[5] ?? null]),
    [
      ['Docs', '/docs', null, 'fd-phone-only'],
      ['Terms', '/terms', null, null],
      ['X', 'https://x.com/EarnKitAI', 'noopener', null],
      ['LinkedIn', 'https://www.linkedin.com/company/tokenfi-inc/', 'noopener', null],
    ],
  );
  // /privacy is a 404 while the `form` flag is off, so the page does not link it.
  assert.ok(!HOME.includes('/privacy') && !/Privacy/.test(HOME));
  // The Docs link shows at 860px and under only; each link is a 44px tap target; the nav steps out by the padding.
  const css = read('app/home.css');
  const [wide, phone] = [css.slice(0, css.indexOf('@media (max-width: 860px)')), css.slice(css.indexOf('@media (max-width: 860px)'), css.indexOf('@media (max-width: 860px) and (max-height: 640px)'))];
  assert.match(wide, /\.fd-foot \.fd-phone-only \{\s*display: none;/);
  assert.match(phone, /\.fd-foot \.fd-phone-only \{\s*display: inline-flex;/);
  assert.match(wide, /\.fd-foot a \{\s*display: inline-flex;\s*align-items: center;\s*justify-content: center;\s*min-height: 44px;\s*min-width: 44px;\s*padding: 0 14px;/);
  assert.match(wide, /\.fd-foot nav \{\s*display: flex;\s*flex-wrap: wrap;\s*margin: 0 -14px;/);
  // Every link off the site carries rel="noopener"; none on the page lacks an address.
  for (const [tag, href] of [...HOME.matchAll(/<a ([^>]*)>/g)].map((m) => [m[1], /href="([^"]*)"/.exec(m[1])?.[1]] as const)) {
    assert.ok(href, tag);
    if (/^https?:/.test(href!)) assert.ok(tag.includes('rel="noopener"'), tag);
  }
});

test('every internal link on the home page is a route that is served with every flag off', () => {
  const internal = [...new Set([...HOME.matchAll(/<a [^>]*href="(\/[^"#?]*)/g)].map((m) => m[1]))];
  assert.deepEqual(internal.sort(), ['/docs', '/terms']);
  for (const path of internal) {
    const file = `app${path}/page.tsx`;
    assert.ok(existsSync(join(FRONTEND, file)), file);
    // A page behind a flag answers 404 through notFound() (as /privacy does); none of these does.
    assert.ok(!/notFound\(|flagOn\(/.test(read(file)), file);
  }
  assert.ok(/flagOn\('form'\)\) notFound\(\)/.test(read('app/privacy/page.tsx')), 'why /privacy is not linked');
});

test('Backed by: nine logos in order at the mock\'s heights, a named list, the loop copy hidden; no Cooper Turley', () => {
  const NAMES = ['The LAO', 'Volt Capital', 'Galaxy', 'IDEO CoLab', 'a_capital', 'Scalar Capital', 'GCR', 'DeFi Alliance', 'Block0'];
  assert.deepEqual(copy.HOME_INVESTORS.map((v) => v.name), NAMES);
  assert.deepEqual(copy.HOME_INVESTORS.map((v) => v.height), [34, 22, 24, 36, 17, 11, 17, 34, 15]);
  const lists = [...HOME.matchAll(/<ul role="list" class="fd-logos"([^>]*)>([\s\S]*?)<\/ul>/g)];
  assert.equal(lists.length, 2);
  assert.equal(lists[0][1], ' aria-labelledby="fd-backed"');
  assert.match(HOME, /<p id="fd-backed" class="fd-label">Backed by<\/p>/);
  assert.equal(lists[1][1], ' aria-hidden="true"');
  const alts = (body: string) => [...body.matchAll(/<img src="\/investors\/([a-z0-9-]+)\.svg" alt="([^"]*)" width="[\d.]+" height="\d+" loading="lazy" decoding="async"\/>/g)];
  assert.deepEqual(alts(lists[0][2]).map((m) => m[2]), NAMES);
  assert.deepEqual(alts(lists[1][2]).map((m) => m[2]), Array(9).fill(''), 'the copy is silent');
  assert.equal((lists[0][2].match(/<li>/g) ?? []).length, 9);
  for (const v of copy.HOME_INVESTORS) {
    const file = read(`public/investors/${v.file}.svg`);
    assert.ok(file.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), v.file);
    assert.ok(!/<script|href=|0A4EC2/i.test(file), v.file);
    // The drawn width keeps the file's own shape (within half a pixel).
    const [, , w, h] = /viewBox="([\d.]+) ([\d.]+) ([\d.]+) ([\d.]+)"/.exec(file)!.slice(1).map(Number);
    assert.ok(Math.abs((w / h) * v.height - v.width) < 0.5, v.file);
  }
  assert.ok(!/cooper|turley/i.test(HOME));
  assert.ok(!/cooper|turley/i.test(JSON.stringify(copy)));
  assert.equal(existsSync(join(FRONTEND, 'public/investors/cooper-turley.svg')), false);
});

test('no site header and no site footer on /: the header slot is empty there, and the page renders neither', () => {
  assert.equal(HomeHeader(), null);
  assert.ok(read('app/@header/default.tsx').includes('<Header />'), 'every other path keeps the site header');
  for (const words of ['data-ek-header', 'data-install', CTA_INSTALL, FOOT_CTA, ART_CREDIT, 'Programs', 'Your record', 'EarnKit home', heroTitle(), ONE_LINE])
    assert.equal(HOME.includes(words), false, words);
  // Internal links are plain <a>: a client-side move from / would keep the empty header slot on the next page.
  for (const f of ['app/page.tsx', 'app/components/home/FirstDollar.tsx', 'app/components/home/icons.tsx']) {
    const src = read(f);
    assert.ok(!/next\/link|'use client'|useState|useEffect|onClick/.test(src), f);
  }
});

test('the page reads complete with scripts off: no client code, CSS-only motion that stops under reduced motion', () => {
  // The only script is the WebSite data block.
  assert.deepEqual([...HOME.matchAll(/<script([^>]*)>/g)].map((m) => m[1]), [' type="application/ld+json"']);
  const css = read('app/home.css');
  assert.ok(read('app/layout.tsx').includes("import './home.css';"));
  // Every selector sits under .fd-site, so no other page is touched.
  const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((r) => r.split('{').slice(-2, -1)[0]?.trim()).filter((x): x is string => !!x && !x.startsWith('@') && !/^(to|from|\d+%)$/.test(x));
  for (const sel of selectors.flatMap((x) => x.split(',').map((y) => y.trim()))) assert.match(sel, /^(body:has\(\.fd-site\)|\.fd-[a-z-]+)/, sel);
  assert.match(css, /\.fd-marquee:hover \.fd-track,\s*\.fd-marquee:focus-within \.fd-track \{\s*animation-play-state: paused;/);
  assert.match(css, /mask-image: linear-gradient\(90deg, transparent, #000 12%, #000 88%, transparent\)/);
  assert.match(css, /\.fd-steps \.fd-step:hover \{\s*flex-grow: 1\.9;/);
  assert.match(css, /\.fd-step:hover::after \{\s*opacity: 0;/);
  assert.match(css, /\.fd-btn:hover svg \{\s*transform: translateX\(3px\);/);
  assert.match(css, /\.fd-btn svg \{\s*flex: none;\s*width: 14px;\s*height: 14px;\s*position: relative;\s*top: 0\.5px;/);
  assert.match(css, /\.fd-btn-big svg \{\s*width: 16px;\s*height: 16px;/);
  const less = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'), css.indexOf('@media print'));
  assert.match(less, /\.fd-step,\s*\.fd-step::after,\s*\.fd-chip,\s*\.fd-btn,\s*\.fd-btn svg \{\s*transition: none !important;/);
  assert.match(less, /\.fd-track \{\s*animation: none !important;/);
  assert.match(less, /\.fd-logos\[aria-hidden='true'\] \{\s*display: none;/);
  // Phone: the steps stack, the Docs pill is left out of the nav, the hero line is 46px.
  const phone = css.slice(css.indexOf('@media (max-width: 860px)'), css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(phone, /\.fd-steps \{\s*flex-direction: column;/);
  assert.match(phone, /\.fd-nav \.fd-glass \{\s*display: none;/);
  assert.match(phone, /\.fd-hero h1 \{\s*font-size: 46px;/);
  // A visible keyboard focus on the art.
  assert.match(css, /\.fd-site a:focus-visible \{\s*outline: 2px solid #fff;/);
});

test('the paintings: the hero is high priority and eager with its three sizes, the rest are lazy; all are decorative', () => {
  assert.equal(HERO_SRCSET, '/art/hero-eckersberg-800.jpg 800w, /art/hero-eckersberg-1600.jpg 1600w, /art/hero-eckersberg-3200.jpg 3200w');
  const page = html(React.createElement(FirstDollar));
  // One preload, the hero's, which React writes itself for a high-priority image: the page adds no second one.
  const preloads = page.match(/<link rel="preload"[^>]*>/g) ?? [];
  assert.equal(preloads.length, 1);
  assert.ok(preloads[0].includes('as="image"') && preloads[0].toLowerCase().includes(`imagesrcset="${HERO_SRCSET}"`), preloads[0]);
  assert.ok(!read('app/components/home/FirstDollar.tsx').includes('rel="preload"'));
  assert.ok(HERO_SIZES.includes('1328px'));
  const art = [...page.matchAll(/<img class="fd-art"([^>]*)>/g)].map((m) => m[1]);
  assert.equal(art.length, 5);
  assert.ok(/fetchpriority="high"/i.test(art[0]) && !art[0].includes('loading="lazy"') && art[0].toLowerCase().includes(`srcset="${HERO_SRCSET}"`), art[0]);
  for (const a of art) assert.ok(a.includes('alt=""'), a);
  for (const a of art.slice(1)) assert.ok(a.includes('loading="lazy"'), a);
  assert.deepEqual(art.slice(1, 4).map((a) => /src="([^"]*)"/.exec(a)![1]), ['/art/step-find-1200.jpg', '/art/step-build-1200.jpg', '/art/step-sell-1200.jpg']);
  assert.match(art[4], /foot-panini-700\.jpg 700w, \/art\/foot-panini-1400\.jpg 1400w, \/art\/foot-panini-2800\.jpg 2800w/);
  // The file a screen takes: the smallest candidate at least as wide as the asked width times the pixel ratio.
  const pick = (srcset: string, sizes: string, width: number, dpr: number) => {
    const asked = sizes.split(', ').map((x) => /^\(max-width: (\d+)px\) (.+)$/.exec(x) ?? [x, '99999', x]).find(([, max]) => width <= Number(max))![2];
    const px = /calc\(100vw - (\d+)px\)/.test(asked) ? width - Number(/- (\d+)px/.exec(asked)![1]) : parseFloat(asked);
    const files = srcset.split(', ').map((c) => Number(/ (\d+)w$/.exec(c)![1]));
    return files.find((w) => w >= px * dpr) ?? files[files.length - 1];
  };
  // A phone never takes the 3200 hero (1.6 MB): 1600 at 2x and 3x. A wide 2x screen may.
  assert.deepEqual([[390, 1], [390, 2], [390, 3], [430, 3], [860, 2], [1440, 1], [1440, 2]].map(([w, d]) => pick(HERO_SRCSET, HERO_SIZES, w, d)), [800, 1600, 1600, 1600, 1600, 1600, 3200]);
  // The Pantheon: 1400 on a phone at 2x and 3x, 2800 only on a wide 2x screen.
  assert.deepEqual([[390, 1], [390, 2], [390, 3], [430, 3], [1440, 1], [1440, 2]].map(([w, d]) => pick(CLOSE_SRCSET, CLOSE_SIZES, w, d)), [700, 1400, 1400, 1400, 1400, 2800]);
  assert.ok(art[4].includes(`sizes="${CLOSE_SIZES}"`));
  // The step tiles have one 1200px file each, under 150 KB, lazy: a 366px tile at 3x needs 1098.
  for (const k of ['find', 'build', 'sell']) assert.ok(readFileSync(join(FRONTEND, `public/art/step-${k}-1200.jpg`)).length < 150_000, k);
  for (const f of [...page.matchAll(/\/art\/[a-z0-9-]+\.jpg/g)].map((m) => m[0])) assert.ok(existsSync(join(FRONTEND, 'public', f)), f);
});

test('the home metadata: the title, the description, the canonical, both cards, index; no grant, crypto or chain word', () => {
  const m = homeMetadata;
  assert.equal(m.title, 'EarnKit: Earn your first dollar');
  assert.equal(m.description, 'An AI team that finds the idea, builds it and sells it with you.');
  assert.equal(String(m.alternates?.canonical), 'https://earnkit.com/');
  assert.deepEqual(m.robots, { index: true, follow: true });
  const og = m.openGraph as { url?: string; title?: string; description?: string; siteName?: string; type?: string; images?: { url: string; width: number; height: number; alt: string }[] };
  assert.deepEqual([og.url, og.title, og.description, og.siteName, og.type], ['https://earnkit.com/', m.title, m.description, 'EarnKit', 'website']);
  assert.deepEqual(og.images, [{ url: '/og-home.jpg', width: 1200, height: 630, alt: 'EarnKit: Earn your first dollar.' }]);
  const tw = m.twitter as { card?: string; site?: string; title?: string; images?: { url: string }[] };
  assert.deepEqual([tw.card, tw.site, tw.title, tw.images?.[0].url], ['summary_large_image', '@EarnKitAI', m.title, '/og-home.jpg']);
  assert.ok(!/grant|crypto|chain|token|prize|hackathon|free\b/i.test(JSON.stringify(m)), JSON.stringify(m));
  // The layout's defaults say the same direction; its metadata still sets no canonical and no robots (the 404).
  assert.equal(SITE_METADATA.title, m.title);
  assert.equal(SITE_METADATA.description, m.description);
  assert.ok(!/grant|hackathon|MCP/i.test(JSON.stringify(SITE_METADATA.keywords)));
  assert.deepEqual(SITE_METADATA.authors, [{ name: 'EarnKit', url: 'https://earnkit.com' }]);
  assert.equal(m.applicationName, 'EarnKit');
  assert.equal(SITE_METADATA.applicationName, undefined, 'a seller\'s terms page inherits the layout');
});

test('the share card is a 1200x630 JPEG in public, and its source page is kept with the mock', () => {
  const file = readFileSync(join(FRONTEND, 'public', HOME_IMAGE.url));
  assert.deepEqual([file[0], file[1]], [0xff, 0xd8]);
  // The frame header (SOF0 or SOF2) holds the height, then the width.
  let i = 2;
  let size: number[] | null = null;
  while (i < file.length && !size) {
    const marker = file[i + 1];
    const len = file.readUInt16BE(i + 2);
    if (marker === 0xc0 || marker === 0xc2) size = [file.readUInt16BE(i + 7), file.readUInt16BE(i + 5)];
    i += 2 + len;
  }
  assert.deepEqual(size, [1200, 630]);
  assert.ok(file.length < 400_000, String(file.length));
  assert.ok(existsSync(join(FRONTEND, '..', '..', 'docs/design-docs-and-implementation-plans/site-v1-mock/og-card.html')));
  assert.ok(existsSync(join(FRONTEND, 'public/og.png')), 'the grant pages keep their card');
});

test('JSON-LD: one Organization on every page (Tokenfi Inc., X and LinkedIn, the contact email) and one WebSite on the home page', () => {
  const [org, ...rest] = blocks(html(React.createElement(SchemaOrg)));
  assert.equal(rest.length, 0);
  assert.equal(org['@type'], 'Organization');
  assert.equal(org.name, 'EarnKit');
  assert.equal(org.legalName, 'Tokenfi Inc.');
  assert.equal(org.url, 'https://earnkit.com/');
  assert.equal(org.logo, 'https://earnkit.com/logo.png');
  assert.ok(existsSync(join(FRONTEND, 'public/logo.png')));
  assert.deepEqual(org.sameAs, ['https://x.com/EarnKitAI', 'https://www.linkedin.com/company/tokenfi-inc/']);
  assert.equal(org.email, 'j@earnkit.com');
  assert.equal(org.slogan, 'Earn your first dollar.');
  assert.equal(org.description, copy.HOME_ABOUT);
  for (const key of ['aggregateRating', 'review', 'offers', 'priceRange', 'mainEntity', 'parentOrganization']) assert.equal(key in org, false, key);
  assert.ok(!/grant|Get funded|crypto|chain/i.test(JSON.stringify(org)));
  // The layout emits it once; the home page adds the WebSite block and no second Organization.
  assert.equal(read('app/layout.tsx').split('<SchemaOrg />').length, 2);
  const onHome = blocks(HOME);
  assert.deepEqual(onHome.map((b) => b['@type']), ['WebSite']);
  assert.equal(onHome[0].url, 'https://earnkit.com/');
  assert.equal(onHome[0].name, 'EarnKit');
  assert.equal(onHome[0].description, copy.HOME_DESCRIPTION);
  assert.deepEqual(onHome[0].publisher, { '@id': org['@id'] });
});

test('the contact email is in the data and the agent files only, never in the page\'s visible words', () => {
  assert.equal(copy.CONTACT_EMAIL, 'j@earnkit.com');
  assert.ok(!HOME.includes(copy.CONTACT_EMAIL));
  assert.ok(!HOME.includes('mailto:'));
  assert.match(LLMS_TEXT, /^Contact: j@earnkit\.com$/m);
  assert.match(read('public/earnkit.txt'), /^Contact: j@earnkit\.com$/m);
});

test('/llms.txt and /earnkit.txt open with the new direction, then keep the grant tools in their own part', () => {
  const txt = read('public/earnkit.txt');
  for (const [name, t] of [['llms.txt', LLMS_TEXT], ['earnkit.txt', txt]] as const) {
    const cut = t.indexOf('\n---\n');
    assert.ok(cut > 0, `${name}: one divider`);
    const [top, tools] = [t.slice(0, cut), t.slice(cut)];
    assert.ok(top.includes(copy.HOME_ABOUT), `${name}: what EarnKit is`);
    assert.ok(top.includes('A founder who wants to earn a first dollar from something of their own.') || top.includes('a founder who wants to earn a first dollar from something of their own.'), `${name}: who it is for`);
    for (const [i, s] of copy.HOME_STEPS.entries()) assert.ok(top.includes(`${i + 1}. ${s.name}. ${s.line}`), `${name}: step ${i + 1}`);
    assert.ok(top.includes(copy.START_URL) && top.includes('https://earnkit.com/docs'), `${name}: how to start`);
    for (const w of ['Tokenfi Inc.', copy.X_URL, copy.LINKEDIN_URL, 'https://earnkit.com/terms']) assert.ok(top.includes(w), `${name}: ${w}`);
    // The new part claims no grants, results, customers, prices or autonomy.
    assert.ok(!/grant|hackathon|MCP|\bfree\b|customers|revenue|autonomous|on its own|\$\d/i.test(top), name);
    assert.match(tools, /^\n---\n\n# EarnKit grant tools\n/);
    assert.ok(tools.includes('https://earnkit.com/grants') && tools.includes('https://earnkit.com/mcp'), name);
    assert.ok(!t.includes('—') && !/\p{Extended_Pictographic}/u.test(t), name);
  }
  // The owner's site proof line stays first in /earnkit.txt.
  assert.match(txt, /^profile: [0-9a-f]{16}\n/);
  for (const tool of ['find', 'track', 'record', 'screen']) assert.match(txt.slice(txt.indexOf('\n---\n')), new RegExp(`\\b${tool}\\b`));
});

test('the sitemap: / first at priority 1, then /grants, /programs, /docs, /docs/start and /terms; /privacy only while the form flag serves it', async () => {
  const entries = await sitemap();
  const at = (path: string) => entries.find((e) => e.url === `https://earnkit.com${path}`);
  assert.equal(entries[0].url, 'https://earnkit.com/');
  assert.equal(entries[0].priority, 1);
  assert.deepEqual(['/grants', '/programs', '/docs', '/docs/start', '/terms'].map((p) => at(p)?.priority), [0.8, 0.8, 0.6, 0.6, 0.3]);
  const { flagOn } = await import('./flags');
  assert.equal(at('/privacy')?.priority, flagOn('form') ? 0.3 : undefined);
  assert.equal(new Set(entries.map((e) => e.url)).size, entries.length, 'no address twice');
  assert.ok(!entries.some((e) => e.url === 'https://earnkit.com'), 'the home address has one spelling');
});

test('robots.txt allows every page and names the sitemap', () => {
  const robots = read('public/robots.txt');
  assert.match(robots, /^User-agent: \*\nAllow: \/\n/);
  assert.ok(!/Disallow/i.test(robots));
  assert.match(robots, /^Sitemap: https:\/\/earnkit\.com\/sitemap\.xml$/m);
});

test('/grants is the old home page: the same view, the site header and footer, its own title and canonical', () => {
  assert.equal(grantsMetadata.title, GRANTS_TITLE);
  assert.equal(GRANTS_TITLE, 'Get funded for what you ship · EarnKit');
  assert.equal(grantsMetadata.description, ONE_LINE);
  assert.equal(String(grantsMetadata.alternates?.canonical), 'https://earnkit.com/grants');
  const og = grantsMetadata.openGraph as { url?: string; images?: { url: string }[] };
  assert.equal(og.url, 'https://earnkit.com/grants');
  assert.equal(og.images?.[0].url, '/og.png', 'the grant pages keep their card');
  assert.equal(grantsRevalidate, 600);
  const page = read('app/grants/page.tsx');
  assert.ok(page.includes("import HomeView from '../HomeView';") && page.includes('<HomeView landing={await getLanding()} />'));
  // The view with a failed read: the old hero and the site footer (the install action, the art credit).
  const old = html(React.createElement(HomeView, { landing: null }));
  assert.ok(textOf(old).includes(heroTitle()) && old.includes('data-install=""') && old.includes(ART_CREDIT) && old.includes(FOOT_CTA));
  // Its header is the layout's slot default: no slot page stands at /grants, so the site header renders there.
  assert.equal(existsSync(join(FRONTEND, 'app/@header/grants')), false);
  const header = html(React.createElement(Header));
  assert.match(header, /^<header data-ek-header=""/);
  assert.match(header, /<a href="\/docs#install" data-install=""/);
  // What pointed at the old home now points at /grants: the delete and sign-out redirects and the catalog refresh.
  const routes = read('lib/v6/me-routes.ts');
  assert.ok(routes.includes("signedOut('/grants?deleted=1')") && routes.includes("signedOut('/grants')") && !routes.includes("signedOut('/')"));
  assert.ok(read('lib/v5/programs-read.ts').includes("revalidatePath('/grants');"));
});

test('/docs/start: "Start", three steps with only what is true today, linked from the docs', () => {
  const m = html(StartPage());
  const t = textOf(m);
  assert.deepEqual([...m.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)].map((x) => x[1]), ['Start']);
  assert.deepEqual([...m.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((x) => textOf(x[1])), ['1. Connect EarnKit', '2. Give your team its instructions', '3. Connect payments']);
  for (const line of [
    'Three steps to set up EarnKit. For now, setup is done with Jenil.',
    'Add EarnKit to your assistant and sign in.',
    'Jenil sends these to each early founder during setup.',
    "You need a Stripe account. Payment links carry your project's tag, so each payment is counted.",
  ]) assert.ok(t.includes(line), line);
  // The team tools are not self-serve: the way in is Jenil, by the same link as every Start earning button.
  assert.match(m, /<a href="https:\/\/x\.com\/jenilt" rel="noopener"[^>]*>Start earning<\/a>/);
  assert.ok(!/self-serve|sign up|automatic/i.test(t));
  assert.equal(startMetadata.description, 'The three steps to set up EarnKit, done with Jenil for now: connect it, give your team its instructions, connect payments.');
  // Step 1 points at the install steps the docs already hold; no instruction text is invented for step 2.
  assert.match(m, /<a[^>]*href="\/docs#install"[^>]*>See the install steps\.<\/a>/);
  assert.equal(copy.START_DOC.steps.length, 3);
  assert.equal('link' in copy.START_DOC.steps[1], false);
  // The tag is real: the brain reads it from a payment's metadata.
  assert.ok(read('lib/brain/stripe-read.ts').includes("metadata `earnkit_project`"));
  assert.ok(!t.includes('\u2014') && !/\$\d|guarantee/i.test(t));
  // The site footer is on it (the header comes from the layout's slot default).
  assert.ok(m.includes(ART_CREDIT));
  assert.equal(startMetadata.title, 'Start · EarnKit');
  assert.equal(String(startMetadata.alternates?.canonical), 'https://earnkit.com/docs/start');
  assert.match(html(DocsPage()), /<a[^>]*href="\/docs\/start"[^>]*>Start: the three steps<\/a>/);
});
