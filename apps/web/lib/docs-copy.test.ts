import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOCS_SECTIONS, FAQ, docsMarkdown, faqJsonLd, linkParts, stripLinks } from './docs-copy';
import { llmsTxt } from './llms';

const all = () => JSON.stringify({ DOCS_SECTIONS, FAQ }) + llmsTxt('https://earnkit.com') + docsMarkdown('https://earnkit.com');

test('docs copy has the sections from the brief, in order', () => {
  assert.deepEqual(
    DOCS_SECTIONS.map((s) => s.title),
    ['How it works', 'Fees', 'Your money', 'Prices and reach', 'Posting on X', 'Changes and refunds', 'For agents'],
  );
});

test('eight FAQ questions, valid FAQPage shape, no link syntax in answers', () => {
  assert.equal(FAQ.length, 8);
  const j = faqJsonLd();
  assert.equal(j['@type'], 'FAQPage');
  assert.equal(j.mainEntity.length, 8);
  for (const q of j.mainEntity) assert.doesNotMatch(q.acceptedAnswer.text, /\]\(/);
});

test('copy has no em dashes and no emojis', () => {
  assert.doesNotMatch(all(), /\u2014/);
  assert.doesNotMatch(all(), /\p{Extended_Pictographic}/u);
});

test('the facts that must be said are said', () => {
  const t = all();
  for (const s of ['0xf96815976523E00e65Be8f34cA5e64b4f41EB19c', '10%', '7 days', 'EU, the UK or Australia', '48 hours', 'within 2 days', 'coming soon']) {
    assert.ok(t.includes(s), s);
  }
});

test('link helpers', () => {
  assert.equal(stripLinks('see [Docs](/docs) now'), 'see Docs now');
  assert.deepEqual(linkParts('a [b](/c) d'), [{ text: 'a ' }, { text: 'b', href: '/c' }, { text: ' d' }]);
  assert.match(docsMarkdown('https://earnkit.com'), /\]\(https:\/\/earnkit\.com\/llms\.txt\)/);
});

test('llms.txt follows llmstxt.org: H1, summary quote, link sections, MCP marked v7.2', () => {
  const t = llmsTxt('https://earnkit.com');
  assert.ok(t.startsWith('# EarnKit\n\n> '));
  assert.match(t, /^## /m);
  assert.match(t, /- \[Docs\]\(https:\/\/earnkit\.com\/docs\)/);
  assert.match(t, /- \[Find creators\]\(https:\/\/earnkit\.com\/creators\)/);
  assert.match(t, /- \[Brand kit\]\(https:\/\/earnkit\.com\/brand\)/);
  assert.match(t, /v7\.2/);
  assert.ok(t.includes('Know your worth'));
});
