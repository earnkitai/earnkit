/**
 * Site v1.4: /docs is the guide to the product, in the home page's look, and the grant tool's install docs are at
 * /grants/docs (docs/design-docs-and-implementation-plans/site-v1-4-docs.md). Pinned on server-rendered HTML, with no
 * browser and no script run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import * as React from 'react';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as copy from './docs-copy';
import { HOME_FOOT_LINKS, START_URL } from './home-copy';
import { LLMS_TEXT } from './llms';
import { VERIFIER_BROWSER_UA, VERIFIER_UA } from './safe-fetch';
import { DOCS_INSTALL_TITLE, DOCS_NAV } from './site-copy';
import { SCREEN_TEXT } from '../v6/screen-tool';
import DocsPage, { metadata as docsMetadata } from '../../app/docs/page';
import DocsHeader from '../../app/@header/docs/page';
import GrantDocsPage, { generateMetadata as grantDocsMetadata } from '../../app/grants/docs/page';
import { INSTALL_HREF } from '../../app/components/common/InstallButton';
import Footer from '../../app/components/common/Footer';
import { HOME_IMAGE } from '../../app/lib/meta';

// tsx compiles the components without the automatic JSX runtime, so they need React in scope.
(globalThis as { React?: typeof React }).React = React;

const FRONTEND = join(import.meta.dirname, '..', '..');
const read = (f: string) => readFileSync(join(FRONTEND, f), 'utf8');
const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const textOf = (markup: string) =>
  markup
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
const DOCS = html(DocsPage());
const TEXT = textOf(DOCS);
/** Every string in the copy module, flattened. */
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
const WORDS = strings({ ...copy }).filter((s) => !s.startsWith('/') && !s.startsWith('http'));

test('/docs says every word of its copy, section by section, and nothing else', () => {
  assert.equal(
    TEXT,
    [
      'Start earning',
      'How EarnKit works', 'A short guide to what EarnKit does, what you need and how to start.',
      'What EarnKit does',
      'EarnKit does the selling work for your project and hands you what to send each day.',
      'You get one brief a day through your own assistant. It holds messages to people you already know, one post, and grant applications that fit your project, all already written.',
      'You edit them and send them from your own accounts.',
      'How a day goes',
      '1', 'Your brief arrives', 'Once a day your assistant brings you the brief: messages to people you already know, one post, and any grant applications that fit.',
      '2', 'You edit and send', 'Everything is already written. You change what you want and send it from your own accounts.',
      '3', 'EarnKit keeps the record', 'EarnKit keeps the record of who you reached and reads the payments in your Stripe account.',
      'What you need',
      'A live project', 'It should be something people can use today.',
      'A Stripe account', 'EarnKit reads your payments from it.',
      'Grok Bot', 'The brief comes through your own assistant, and today that is Grok Bot only.',
      'How to start',
      "Setup is done with Jenil, EarnKit's founder, on calls. Press the button below to open a conversation with him on X.",
      'The first cohort of 10 founders is free and starts on Monday 21 December 2026.',
      'Start earning',
      'What it keeps track of', 'Who you reached.', 'Who replied, as you report it.', 'Your payments, checked against your Stripe account.',
      'What it does not do',
      'EarnKit does not send anything for you. You send every message and every post yourself, from your own accounts.',
      'It does not guarantee customers.',
      'Where it stands',
      'EarnKit went live on 9 December 2026. Its founder is its first user, and it has no customers yet.',
      'The first cohort of 10 founders starts on Monday 21 December 2026.',
      'Questions',
      'Is it free?', 'Yes. The first cohort of 10 founders is free.',
      'What is Grok Bot?', 'Grok Bot is the assistant your daily brief comes through. It is the only assistant EarnKit works with today, and Jenil sets it up with you on a call.',
      'What does EarnKit see of my Stripe account?', 'It reads your payments so it can count them. It never charges or refunds anyone.',
      'Can I stop?', 'Yes. You can stop at any time by telling Jenil.',
      'Who is behind it?', 'Jenil is the founder. EarnKit is a product of Tokenfi Inc.',
      'The grant tool',
      "Looking for the grant tool's install steps? They are on the grant docs page now.", 'Open the install steps',
      'The sign-in for your grant record is on that page too.', 'Go to the record sign-in',
      'The note on EarnKit-verifier, the reader that checks program pages, has moved there as well.', 'Read about the reader',
      'Tokenfi Inc.', 'Grants', 'Terms', 'X', 'LinkedIn',
    ].join(' '),
  );
});

test('the copy rules: no em dash, no emoji, no mechanism words, no invented claims, five questions at most', () => {
  for (const s of [...WORDS, TEXT, String(docsMetadata.title), String(docsMetadata.description)]) {
    assert.ok(!/[—–]/.test(s) && !/\p{Extended_Pictographic}/u.test(s), s);
    // Outcomes, never mechanisms.
    assert.ok(!/\b(MCP|tools|orders?|brain|connector|server|API|OAuth|agent)\b/i.test(s), s);
    // Nothing the product does not do today, and no money figure.
    assert.ok(!/calendar|booking|invoice|\$\d|guaranteed\b|autonomous|on its own\b/i.test(s), s);
    // No "X. Not Y." line.
    assert.ok(!/\. Not [a-z]/.test(s), s);
  }
  // Full sentences: every body line ends as one.
  const body = [...copy.DOCS_WHAT.text, ...copy.DOCS_DAY.steps.map((x) => x.text), ...copy.DOCS_NEED.items.map((x) => x.text), ...copy.DOCS_BEGIN.text, ...copy.DOCS_TRACKS.items,
    ...copy.DOCS_NOT.text, ...copy.DOCS_STANDS.text, ...copy.DOCS_QUESTIONS.items.map((x) => x.a), ...copy.DOCS_GRANT_TOOL.rows.map((x) => x.text), copy.DOCS_SUB, copy.DOCS_DESCRIPTION];
  for (const s of body) assert.match(s, /^[A-Z].*\.$/, s);
  for (const q of copy.DOCS_QUESTIONS.items) assert.match(q.q, /\?$/);
  assert.ok(copy.DOCS_QUESTIONS.items.length <= 5);
  assert.equal(copy.DOCS_DAY.steps.length, 3);
  assert.equal(copy.DOCS_NEED.items.length, 3);
  // The only numbers are the cohort's size and the two dates.
  assert.deepEqual([...new Set(TEXT.match(/\d+/g))].sort(), ['1', '10', '2', '2026', '21', '3', '9']);
  assert.ok(TEXT.split(' ').length < 500, `the page is ${TEXT.split(' ').length} words`);
  // The owner's email stays where it was: not on this page.
  assert.ok(!DOCS.includes('@earnkit.com') && !DOCS.includes('mailto:'));
});

test('the page is in the home page\'s look: its wrapper, nav, button and footer, one h1, the sections in order, no site header', () => {
  assert.ok(DOCS.includes('<div class="fd-site fd-docs"><header class="fd-doc-head">'));
  assert.deepEqual([...DOCS.matchAll(/<h1[^>]*>([^<]*)<\/h1>/g)].map((m) => m[1]), [copy.DOCS_TITLE]);
  assert.deepEqual(
    [...DOCS.matchAll(/<section id="([^"]+)" aria-labelledby="\1-title" class="fd-doc-part"><h2 id="\1-title">([^<]*)<\/h2>/g)].map((m) => [m[1], m[2]]),
    [['what', 'What EarnKit does'], ['day', 'How a day goes'], ['need', 'What you need'], ['start', 'How to start'], ['tracks', 'What it keeps track of'], ['limits', 'What it does not do'],
      ['status', 'Where it stands'], ['questions', 'Questions'], ['grant-tool', 'The grant tool']],
  );
  // The same action as the home page's button, twice: the nav and "How to start".
  const starts = [...DOCS.matchAll(/<a href="([^"]+)" rel="noopener" class="(fd-btn[^"]*)">Start earning<svg/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(starts, [[START_URL, 'fd-btn'], [START_URL, 'fd-btn fd-btn-big']]);
  assert.equal(copy.DOCS_BEGIN.href, START_URL);
  assert.match(DOCS, /<a href="\/" aria-label="EarnKit home" class="fd-doc-home">/);
  // The home page's footer, without the link to this page, with the grants page added.
  assert.match(DOCS, /<footer class="fd-foot"><span>Tokenfi Inc\.<\/span><nav aria-label="Footer">/);
  assert.deepEqual(copy.DOCS_FOOT_LINKS.map((l) => l.href), ['/grants', ...HOME_FOOT_LINKS.map((l) => l.href).filter((h) => h !== '/docs')]);
  // No site header, no install action and no client code: the header slot at /docs is empty.
  assert.equal(DocsHeader(), null);
  assert.ok(!DOCS.includes('data-ek-header') && !DOCS.includes('data-install') && !DOCS.includes('<button'));
  assert.ok(!read('app/docs/page.tsx').includes("'use client'"));
  // Its styles are home.css's, and the painting is one the home page already ships.
  const css = read('app/home.css');
  for (const c of ['fd-docs', 'fd-doc-head', 'fd-doc-home', 'fd-doc-head-in', 'fd-doc', 'fd-doc-part', 'fd-doc-body', 'fd-doc-steps', 'fd-doc-num', 'fd-doc-list', 'fd-doc-action', 'fd-doc-link'])
    assert.ok(css.includes(`.${c}`) && DOCS.includes(c), c);
  const art = DOCS.match(/<img class="fd-art" src="([^"]+)" alt=""/)?.[1];
  assert.ok(art && existsSync(join(FRONTEND, 'public', art)), art);
});

test('every link on /docs goes to a route that exists; internal links are plain <a>', () => {
  const hrefs = [...DOCS.matchAll(/<a[^>]* href="([^"]+)"/g)].map((m) => m[1]);
  const internal = [...new Set(hrefs.filter((h) => h.startsWith('/')))];
  assert.deepEqual(internal.sort(), ['/', '/grants', '/grants/docs#install', '/grants/docs#record', '/grants/docs#verifier', '/terms']);
  for (const h of internal) {
    const path = h.split('#')[0];
    assert.ok(existsSync(join(FRONTEND, 'app', path, 'page.tsx')), h);
  }
  for (const h of hrefs.filter((x) => !x.startsWith('/'))) assert.match(h, /^https:\/\/(x\.com|www\.linkedin\.com)\//, h);
  // The anchors the grant tool links name are on the grant tool's page.
  const grant = html(GrantDocsPage());
  for (const id of ['install', 'record', 'verifier']) assert.ok(grant.includes(`id="${id}"`), id);
});

test('the old /docs anchors still land on /docs, each on the row that says where it went', () => {
  for (const [id, to] of [['install', '/grants/docs#install'], ['record', '/grants/docs#record'], ['verifier', '/grants/docs#verifier']]) {
    assert.match(DOCS, new RegExp(`<li id="${id}"><p>[^<]+</p><a class="fd-doc-link" href="${to}">`), id);
  }
  assert.ok(TEXT.includes("Looking for the grant tool's install steps?"));
  // No id twice on the page.
  const ids = [...DOCS.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
});

test('/docs metadata: its own title and description, the canonical, and the home page\'s card', () => {
  assert.equal(docsMetadata.title, 'How EarnKit works · EarnKit');
  assert.equal(docsMetadata.description, 'What EarnKit does, how a day goes, what you need and how to start.');
  assert.equal(String(docsMetadata.alternates?.canonical), 'https://earnkit.com/docs');
  const og = docsMetadata.openGraph as { url?: string; title?: string; description?: string; siteName?: string; images?: { url: string }[] };
  assert.equal(og.url, 'https://earnkit.com/docs');
  assert.equal(og.title, docsMetadata.title);
  assert.equal(og.description, docsMetadata.description);
  assert.equal(og.siteName, 'EarnKit');
  assert.equal(og.images?.[0].url, HOME_IMAGE.url);
  const tw = docsMetadata.twitter as { images?: { url: string }[] };
  assert.equal(tw.images?.[0].url, HOME_IMAGE.url);
});

test('/grants/docs renders the grant tool\'s install docs as they were, with the site footer and its own address', () => {
  const m = html(GrantDocsPage());
  const t = textOf(m);
  assert.match(m, new RegExp(`<h1 id="install-title"[^>]*>${DOCS_INSTALL_TITLE}</h1>`));
  for (const s of ['https://earnkit.com/mcp', 'What happens next', 'How a session goes', 'Your record', 'For program owners', 'How programs are checked', 'Reader']) assert.ok(t.includes(s), s);
  for (const [href] of DOCS_NAV) assert.ok(m.includes(`id="${href.slice(1)}"`), href);
  assert.ok(m.includes('id="verifier"') && m.includes('data-ek-code'));
  // The link to the old Start page is gone with that page; nothing on it points at /docs for the install steps.
  assert.ok(!m.includes('/docs/start') && !/href="\/docs[#"]/.test(m));
  const meta = grantDocsMetadata();
  assert.equal(meta.title, `${DOCS_INSTALL_TITLE} · EarnKit`);
  assert.equal(String(meta.alternates?.canonical), 'https://earnkit.com/grants/docs');
  assert.equal((meta.openGraph as { images?: { url: string }[] }).images?.[0].url, '/og.png', 'the grant pages keep their card');
  // Its header is the layout's slot default (the site header): no slot page stands at /grants/docs.
  assert.equal(existsSync(join(FRONTEND, 'app/@header/grants')), false);
  // The components moved with it, unchanged in name.
  for (const f of ['DocsView.tsx', 'DocsNav.tsx', 'InstallCard.tsx', 'ExpiredNote.tsx']) {
    assert.ok(existsSync(join(FRONTEND, 'app/grants/docs', f)), f);
    assert.equal(existsSync(join(FRONTEND, 'app/docs', f)), false, f);
  }
});

test('what meant the install docs now points at /grants/docs: the install action, the redirects, the site chrome, the reader, the agent files', () => {
  assert.equal(INSTALL_HREF, '/grants/docs#install');
  assert.ok(read('app/install/page.tsx').includes("permanentRedirect('/grants/docs#install')"));
  assert.ok(read('app/docs/start/page.tsx').includes("permanentRedirect('/docs#start')"));
  const routes = read('lib/v6/me-routes.ts');
  for (const to of ["'/grants/docs?expired=1#record'", "'/grants/docs#record'", "'/grants/docs?signin=1#record'"]) assert.ok(routes.includes(to), to);
  for (const f of ['app/me/page.tsx', 'app/me/start/page.tsx']) assert.ok(read(f).includes("redirect('/grants/docs#record')"), f);
  // The grant pages' header and footer: Docs is the grant tool's docs.
  assert.ok(read('app/components/site/NavLinks.tsx').includes("{ label: 'Docs', href: '/grants/docs' }"));
  assert.match(html(React.createElement(Footer)), /<a[^>]*href="\/grants\/docs"[^>]*>Docs<\/a>/);
  for (const ua of [VERIFIER_UA, VERIFIER_BROWSER_UA]) assert.ok(ua.endsWith('+https://earnkit.com/grants/docs#verifier)'), ua);
  assert.ok(SCREEN_TEXT.notReviewer.endsWith('Message EarnKit on X from earnkit.com/grants/docs for reviewer access.'));
  // The agent files: the guide in the new part, the install steps in the grant part. llms.txt's grant part is pinned
  // byte for byte (lib/brain/mcp.test.ts), so its /docs#install stays and lands on this page's "install" row.
  const [llmsTop, llmsTools] = [LLMS_TEXT.slice(0, LLMS_TEXT.indexOf('\n---\n')), LLMS_TEXT.slice(LLMS_TEXT.indexOf('\n---\n'))];
  const txt = read('public/earnkit.txt');
  const [txtTop, txtTools] = [txt.slice(0, txt.indexOf('\n---\n')), txt.slice(txt.indexOf('\n---\n'))];
  for (const top of [llmsTop, txtTop]) {
    assert.match(top, /https:\/\/earnkit\.com\/docs\b(?!\/)/);
    assert.ok(!top.includes('/docs/start') && !top.includes('/grants/docs'));
  }
  assert.ok(llmsTools.includes("Every agent's steps: https://earnkit.com/docs#install"));
  assert.ok(txtTools.includes('https://earnkit.com/grants/docs#install') && !/earnkit\.com\/docs/.test(txtTools));
  // Nothing in the app or the libraries still sends anyone to /docs#install, /docs#record or /docs#verifier.
  for (const f of ['lib/v5/safe-fetch.ts', 'lib/v6/screen-tool.ts', 'lib/v6/me-routes.ts', 'app/components/common/InstallButton.tsx', 'app/components/common/Footer.tsx'])
    assert.ok(!/['"`/ ]\/docs[#?'"]|earnkit\.com\/docs[# ]/.test(read(f).replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')), f);
});
