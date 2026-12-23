import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOCS_SECTIONS, EXAMPLE, FAQ, docsMarkdown, faqJsonLd, linkParts, stripLinks } from './docs-copy';
import { llmsTxt } from './llms';
import { prices } from './worth/worth';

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

const sectionText = (id: string) => {
  const s = DOCS_SECTIONS.find((x) => x.id === id);
  assert.ok(s, id);
  return s.blocks.flatMap((b) => [b.h ?? '', ...b.p]).join(' ');
};
const faq = (start: string) => {
  const f = FAQ.find((x) => x.q.startsWith(start));
  assert.ok(f, start);
  return f.a;
};

test('llms.txt carries the v7.3 offer, receipt and lock lines', () => {
  const t = llmsTxt('https://earnkit.com');
  for (const w of [
    "Make an offer to anyone on X, even if they aren't on EarnKit yet. They have 7 days to answer.",
    'Once a creator is paid, the booking page shows a public receipt: who, what and the Basescan link. Never the brief.',
    'If the creator is on EarnKit with a saved wallet, the founder can sign ahead; the money moves only when they say yes.',
  ]) assert.ok(t.includes(w), w);
});

test('each section says its facts', () => {
  const facts: Record<string, string[]> = {
    'how-it-works': ['Base Account or your own wallet', 'Request a creator. Pay only after they say yes.', 'Your money sits in an audited escrow on Base.', 'The creator is paid 24h after the post goes live. If the post is gone, you get it back.', 'No answer in 72h, or no payment in 48h after a yes: the request closes, nothing is charged.', 'picks a post date, 3 to 30 days out', 'counters once with another date', "Make an offer to anyone on X, even if they aren't on EarnKit yet. They have 7 days to answer.", 'Once a creator is paid, the booking page shows a public receipt: who, what and the Basescan link. Never the brief.'],
    fees: ['Creators pay nothing', '10% on top', 'every refund is 100%', 'Your first paid booking has no fee.'],
    'your-money': ['never holds your money', 'AuthCaptureEscrow', '0xf96815976523E00e65Be8f34cA5e64b4f41EB19c', 'basescan.org/address/0xf96815976523E00e65Be8f34cA5e64b4f41EB19c', 'Basescan'],
    'prices-and-reach': ['last 20 original posts', 'past 90 days', 'fewer than 5 posts', '$4.70', 'never go below $20, or $10 for a quote post', '3 times a post', 'half a post', '1.67 times a post', '7 days'],
    'posting-on-x': ['Paid partnership', 'EU, the UK or Australia', 'never posts for you'],
    'changes-and-refunds': ['counter a request once', 'until it is paid out', 'within 2 days'],
    'for-agents': ['https://earnkit.com/mcp', 'find_creators', 'worth', 'claude mcp add --transport http earnkit https://earnkit.com/mcp', 'Booking through agents is coming next', '/llms.txt'],
  };
  for (const [id, want] of Object.entries(facts)) {
    const t = sectionText(id);
    for (const w of want) assert.ok(t.includes(w), `${id}: ${w}`);
  }
  assert.ok(faq('Can I use EarnKit outside the US?').includes('EU, the UK or Australia'));
  assert.ok(faq('What does EarnKit cost creators?').includes('Nothing'));
  assert.ok(faq("What happens if the creator doesn't post?").includes('3 to 30 days out'));
  // v7.2: no v7.1 per-format due-date promise anywhere in the docs.
  for (const s of DOCS_SECTIONS) for (const t of s.blocks.flatMap((b) => b.p)) assert.ok(!/within (7|10|21) days/.test(t), t);
  assert.ok(faq('Does EarnKit post for me?').startsWith('No.'));
});

test('the pricing example matches the worth engine', () => {
  const p = prices(38200);
  const fee = Math.round(p.post * 1.1);
  assert.ok(sectionText('fees').includes(`A $${p.post} post costs the founder $${fee}, and the creator gets $${p.post}`));
  const llms = llmsTxt('https://earnkit.com');
  assert.equal(EXAMPLE, '38,200 people see a typical post, so a post is $180, a video $540, a quote post $90 and a podcast mention $300.');
  assert.ok(EXAMPLE.includes(`a post is $${p.post}, a video $${p.video}, a quote post $${p.quote} and a podcast mention $${p.podcast}.`));
  for (const t of [sectionText('prices-and-reach'), faq('How much should I charge'), llms]) assert.ok(t.includes(EXAMPLE));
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

test('v7.2 dates and the free booking: llms.txt and the docs say the agreed date and the first paid booking', () => {
  const t = all()
  assert.ok(!/Due within|within (7|10|21) days|first request has no fee/.test(t))
  const l = llmsTxt('https://earnkit.com')
  assert.ok(l.includes('the founder picks one, 3 to 30 days out'))
  assert.ok(l.includes('Your first paid booking has no fee.'))
  assert.ok(l.includes('Off unless the creator turns it on.'))
});

test('v7.4: quote post is on sale with its floor; reply is never offered; nobody is paid on posting', () => {
  const t = all();
  assert.match(llmsTxt('https://earnkit.com'), /^- Quote post: .*0\.5 x the post price, minimum \$10\./m);
  assert.doesNotMatch(t, /\ba reply\b|^- Reply/im);
  assert.doesNotMatch(t, /until the post is live|once it's live|the moment it's live/i);
});
