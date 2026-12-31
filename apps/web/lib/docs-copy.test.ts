import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOCS_SECTIONS, FAQ, docsMarkdown, faqJsonLd, linkParts, stripLinks } from './docs-copy';
import { llmsTxt } from './llms';
import { CALL_AHEAD_MS, CALL_ANSWER_MS, CALL_CANCEL_MS, CALL_FIX_MS, CALL_LATE_CANCEL_MS, CALL_MOVES, CALL_NOTICE_MS, CALL_OWNER_MS, CALL_PAYOUT_MS, CALL_PICK_MS } from './booking/call-rules';
import { feeCents } from './booking/rules';
import { MAX_CALL_BRIEF, MIN_CALL_PRICE } from './formats';

const all = () => JSON.stringify({ DOCS_SECTIONS, FAQ }) + llmsTxt('https://earnkit.com') + docsMarkdown('https://earnkit.com');

test('docs copy has the sections from the brief, in order', () => {
  assert.deepEqual(
    DOCS_SECTIONS.map((s) => s.title),
    ['Paid posts on X', 'Fees for posts', 'Where the money sits', 'Prices and reach', 'Posting on X', 'Changes and refunds for posts', 'Calls', 'What a call costs', 'Picking and moving the time', 'Calling it off', 'After the call', 'For agents'],
  );
});

test('twelve FAQ questions, valid FAQPage shape, no link syntax in answers', () => {
  assert.equal(FAQ.length, 12);
  const j = faqJsonLd();
  assert.equal(j['@type'], 'FAQPage');
  assert.equal(j.mainEntity.length, 12);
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
/** EarnKit's own 7 days to decide about a call are not a due date. */
const beyondDecisions = (t: string) => t.replace(/decides within 7 days|No decision within 7 days/g, '');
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
    fees: ['Creators pay nothing', '10% on top', 'every refund is 100%', 'Your first paid post booking has no fee.'],
    'your-money': ['never holds your money', 'AuthCaptureEscrow', '0xf96815976523E00e65Be8f34cA5e64b4f41EB19c', 'basescan.org/address/0xf96815976523E00e65Be8f34cA5e64b4f41EB19c', 'Basescan'],
    'prices-and-reach': ['last 20 original posts', 'past 90 days', 'fewer than 5 posts', 'You set your own price for each format. EarnKit never sets or suggests one.', 'The lowest is $20, or $10 for a quote post', '7 days'],
    'posting-on-x': ['Paid partnership', 'EU, the UK or Australia', 'never posts for you'],
    'changes-and-refunds': ['counter a request once', 'until it is paid out', 'within 2 days'],
    'for-agents': ['https://earnkit.com/mcp', 'find_creators', 'One read-only tool', 'claude mcp add --transport http earnkit https://earnkit.com/mcp', 'Booking through agents is coming next', '/llms.txt'],
  };
  for (const [id, want] of Object.entries(facts)) {
    const t = sectionText(id);
    for (const w of want) assert.ok(t.includes(w), `${id}: ${w}`);
  }
  assert.ok(faq('Can I use EarnKit outside the US?').includes('EU, the UK or Australia'));
  assert.ok(faq('What does EarnKit cost creators?').includes('Nothing'));
  assert.ok(faq("What happens if the creator doesn't post?").includes('3 to 30 days out'));
  // v7.2: no v7.1 per-format due-date promise anywhere in the docs.
  for (const s of DOCS_SECTIONS) for (const t of s.blocks.flatMap((b) => b.p)) assert.ok(!/within (7|10|21) days/.test(beyondDecisions(t)), t);
  assert.ok(faq('Does EarnKit post for me?').startsWith('No.'));
});

test('v7.4.2: nothing says what a post is worth, or how a price comes from views', () => {
  assert.doesNotMatch(all(), /\bworth\b|\$4\.70|divide(d|s)? by 1,000|times a post|x the post price|rough range/i);
  assert.ok(faq('How much should I charge').startsWith('That is up to you.'));
  assert.ok(sectionText('fees').includes('A $180 post costs the founder $198, and the creator gets $180'));
});

test('link helpers', () => {
  assert.equal(stripLinks('see [Docs](/docs) now'), 'see Docs now');
  assert.deepEqual(linkParts('a [b](/c) d'), [{ text: 'a ' }, { text: 'b', href: '/c' }, { text: ' d' }]);
  assert.match(docsMarkdown('https://earnkit.com'), /\]\(https:\/\/earnkit\.com\/llms\.txt\)/);
});

test('llms.txt follows llmstxt.org: H1, summary quote, link sections, what the MCP can do', () => {
  const t = llmsTxt('https://earnkit.com');
  assert.ok(t.startsWith('# EarnKit\n\n> '));
  assert.match(t, /^## /m);
  assert.match(t, /- \[Docs\]\(https:\/\/earnkit\.com\/docs\)/);
  assert.match(t, /- \[Find creators\]\(https:\/\/earnkit\.com\/creators\)/);
  assert.match(t, /- \[Brand kit\]\(https:\/\/earnkit\.com\/brand\)/);
  assert.match(t, /Booking through agents is coming next/);
  assert.ok(t.includes('Founders pay creators on X to post'));
});

test('v7.2 dates and the free booking: llms.txt and the docs say the agreed date and the first paid booking', () => {
  const t = beyondDecisions(all())
  assert.ok(!/Due within|within (7|10|21) days|first request has no fee/.test(t))
  const l = llmsTxt('https://earnkit.com')
  assert.ok(l.includes('the founder picks one, 3 to 30 days out'))
  assert.ok(l.includes("A founder's first paid post booking has no fee."))
  assert.ok(l.includes('A format with no price is off.'))
});

test('v7.4: quote post is on sale with its floor; reply is never offered; nobody is paid on posting', () => {
  const t = all();
  assert.match(llmsTxt('https://earnkit.com'), /^- Prices: .*Minimum \$20, or \$10 for a quote post\./m);
  assert.doesNotMatch(t, /\ba reply\b|^- Reply/im);
  assert.doesNotMatch(t, /until the post is live|once it's live|the moment it's live/i);
});

test('what the docs say about calls is what the rules do', () => {
  const H = 3600_000;
  const D = 24 * H;
  const time = sectionText('call-time');
  const after = sectionText('after-the-call');
  const off = sectionText('call-cancel');
  assert.match(time, new RegExp(`${CALL_PICK_MS / D} days from the payment`));
  assert.match(time, new RegExp(`up to ${CALL_AHEAD_MS / D} days after the payment`));
  assert.match(time, new RegExp(`until ${CALL_NOTICE_MS / H} hours before it starts`));
  assert.match(time, new RegExp(`move a call ${CALL_MOVES} times`));
  assert.match(time, new RegExp(`once in the first ${CALL_FIX_MS / 60_000} minutes`));
  assert.match(off, new RegExp(`comes back after ${CALL_CANCEL_MS / H} hours`));
  assert.match(off, new RegExp(`less than ${CALL_LATE_CANCEL_MS / H} hours away`));
  assert.match(after, new RegExp(`paid ${CALL_PAYOUT_MS / H} hours after the call ends`));
  assert.match(after, new RegExp(`then has ${CALL_ANSWER_MS / H} hours to answer`));
  assert.match(after, new RegExp(`decides within ${CALL_OWNER_MS / D} days`));
  const fee = feeCents(20_000, false, 'call');
  assert.match(sectionText('call-price'), new RegExp(`A \\$200 call costs the founder \\$${(20_000 + fee) / 100}, and the person gets \\$200`));
  assert.match(sectionText('calls'), new RegExp(`from \\$${MIN_CALL_PRICE} to \\$100,000`));
  assert.match(sectionText('calls'), new RegExp(`up to ${MAX_CALL_BRIEF} characters`));
});

test('no page offers a card, and nobody on a call is called a customer', () => {
  assert.doesNotMatch(all(), /apple pay|credit card|pay (by|with a?) ?card|customer/i);
});
