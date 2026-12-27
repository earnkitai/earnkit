import { WORTH } from './worth/config';
import { ESCROW_ADDRESS, ESCROW_BASESCAN } from './site';

/**
 * The Docs, written once. Used by /docs, /llms-full.txt and the FAQPage JSON-LD.
 * Inline links use [text](url); everything else is plain text.
 */
export type DocBlock = { h?: string; p: string[] };
export type DocSection = { id: string; title: string; blocks: DocBlock[] };
export type Faq = { q: string; a: string };


export const DOCS_INTRO =
  'Creators on X set their price, and founders request them for posts at that price.';

export const DOCS_SECTIONS: DocSection[] = [
  {
    id: 'how-it-works',
    title: 'How it works',
    blocks: [
      {
        h: 'For creators',
        p: [
          'Continue with X and set your prices. Only the price of a post is needed: leave another format blank and it stays off until you give it a price. You can change them any time.',
          'A founder sends you a request. You accept, counter once or decline. Say yes and tell us where to pay you: a Base Account or your own wallet. The founder then pays and the money is locked. Post it on X with Paid partnership turned on, and paste the link. You are paid in USDC on Base 24 hours after the post goes live.',
        ],
      },
      {
        h: 'For founders',
        p: [
          'Request a creator. Pay only after they say yes. Pick a post, a video or a quote post, write a short brief and send it. Nothing is charged until the creator accepts.',
          'Your money sits in an audited escrow on Base. EarnKit never holds it. The creator is paid 24h after the post goes live. If the post is gone, you get it back.',
        ],
      },
      {
        h: 'How booking works',
        p: [
          'Five steps. The founder sends a request. The creator accepts, counters once or declines. The founder pays on Base and the money is locked. The creator posts on X and pastes the link, and EarnKit reads the post. 24 hours later EarnKit reads it again and the creator is paid.',
          'A quote post is a quote of your own post on X, with the creator\'s take. Paste the link to your post when you send the request.',
          'No answer in 72h, or no payment in 48h after a yes: the request closes, nothing is charged.',
          "Make an offer to anyone on X, even if they aren't on EarnKit yet. They have 7 days to answer.",
          'Once a creator is paid, the booking page shows a public receipt: who, what and the Basescan link. Never the brief.',
          'You can follow every step on the booking page, and every payment links to Basescan.',
        ],
      },
      {
        h: 'Due dates',
        p: ['The founder picks a post date, 3 to 30 days out. The creator accepts it or counters once with another date. The date shown is the last day to post, to the end of that day in UTC.'],
      },
    ],
  },
  {
    id: 'fees',
    title: 'Fees',
    blocks: [
      {
        p: [
          'Creators pay nothing. Founders pay 10% on top of the creator\'s price. A $180 post costs the founder $198, and the creator gets $180.',
          'Your first paid booking has no fee.',
          'The fee is only taken when the money is released to the creator. So every refund is 100%, fee included.',
        ],
      },
    ],
  },
  {
    id: 'your-money',
    title: 'Your money',
    blocks: [
      {
        p: [
          `EarnKit never holds your money. Payments run through the Commerce Payments escrow on Base, an audited contract (AuthCaptureEscrow, [${ESCROW_ADDRESS}](${ESCROW_BASESCAN})), not an EarnKit wallet.`,
          'Nothing is charged until the creator says yes. When the founder pays, the USDC is locked in that contract with the creator named as the receiver. From there it can only go two ways: to the creator 24h after the post goes live, or back to the founder.',
          'Refunds follow rules, not requests: a missed date or a post that is gone at 24h returns 100% automatically, fee included. A flagged post is reviewed by EarnKit and either released or refunded. Every booking links to its transactions on Basescan.',
        ],
      },
    ],
  },
  {
    id: 'prices-and-reach',
    title: 'Prices and reach',
    blocks: [
      {
        p: [
          `Your reach is how many people see a typical post of yours: the middle value of views across your last ${WORTH.postsConsidered} original posts from the past ${WORTH.windowDays} days. Replies and reposts don't count. With fewer than ${WORTH.minPosts} posts, we wait until you have more. You can go live without them, but founders won't find you in Find creators until your views show.`,
          `You set your own price for each format. EarnKit never sets or suggests one. The lowest is $${WORTH.minPostPrice}, or $${WORTH.minQuotePrice} for a quote post.`,
          `Numbers refresh at most every ${WORTH.cacheDays} days.`,
        ],
      },
    ],
  },
  {
    id: 'posting-on-x',
    title: 'Posting on X',
    blocks: [
      {
        p: [
          'Turn on Paid partnership when you post. It is X\'s rule for paid posts, and it keeps your account safe. You post by hand, as you always do. EarnKit never posts for you.',
          'X does not allow paid partnerships for crypto products in the EU, the UK or Australia. If you are promoting a crypto product, book creators outside those places.',
          'EarnKit pays for reach, never for likes, reposts or follows.',
        ],
      },
    ],
  },
  {
    id: 'changes-and-refunds',
    title: 'Changes and refunds',
    blocks: [
      {
        p: [
          'A creator can counter a request once, with a new price, a new date or both. The founder takes it or lets it go, and nothing is charged until the founder pays.',
          'If the founder pays and the post does not go live by the due date, the money returns 100%.',
          'After a post is live, the founder can flag a problem until it is paid out: a deleted post, a missing must-have, the wrong account. EarnKit reviews every flag within 2 days and either releases the money or refunds it.',
        ],
      },
    ],
  },
  {
    id: 'for-agents',
    title: 'For agents',
    blocks: [
      {
        p: [
          'Any agent can find creators at https://earnkit.com/mcp. No sign-in. One read-only tool: find_creators (query, topic, max_price) lists live creators with reach, prices and a page URL.',
          'Claude Code: claude mcp add --transport http earnkit https://earnkit.com/mcp',
          'Other clients: {"mcpServers": {"earnkit": {"type": "http", "url": "https://earnkit.com/mcp"}}}',
          'Booking through agents is coming next. Until then, [llms.txt](/llms.txt) and [llms-full.txt](/llms-full.txt) describe EarnKit for answer engines.',
        ],
      },
    ],
  },
];

export const FAQ: Faq[] = [
  {
    q: 'How much should I charge for a sponsored post on X?',
    a: "That is up to you. You set your own price for each format, and EarnKit never sets or suggests one. If you already do paid posts, start with what you charge now. You can change it any time.",
  },
  {
    q: 'Is it safe to pay a creator on EarnKit?',
    a: 'Yes. Nothing is charged until the creator says yes. Your USDC then sits in an audited escrow on Base, not with EarnKit. The creator is paid 24h after the post goes live. If the post is gone, you get it back.',
  },
  {
    q: 'Does EarnKit post for me?',
    a: 'No. You post by hand on X with Paid partnership turned on, then paste the link. EarnKit only reads your public posts and their views.',
  },
  {
    q: 'What does EarnKit cost creators?',
    a: 'Nothing. Creators keep 100% of their price. Founders pay a 10% fee on top, taken only when the money is released.',
  },
  {
    q: "What happens if the creator doesn't post?",
    a: 'The founder gets 100% back, fee included. Every booking has a post date, agreed before the founder pays, 3 to 30 days out.',
  },
  {
    q: 'Can I use EarnKit outside the US?',
    a: 'Yes, anywhere you can use X and USDC on Base. One rule from X: paid partnerships for crypto products are not allowed in the EU, the UK or Australia, so book creators outside those places for crypto products.',
  },
  {
    q: 'Why Base?',
    a: 'Payments on Base settle in seconds and cost cents, and the escrow contract that holds the money is audited and public. Creators are paid in USDC to a Base Account or any wallet.',
  },
  {
    q: 'How do you count who sees my posts?',
    a: `From the views on your last ${WORTH.postsConsidered} original posts in the past ${WORTH.windowDays} days. We take the middle value, so one viral post doesn't change it. Founders see that number on your page, next to the prices you set.`,
  },
];

/** Inline [text](url) links as plain text, for JSON-LD. */
export const stripLinks = (s: string) => s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');

/** Splits a paragraph into text and link parts for rendering. */
export function linkParts(s: string): ({ text: string } | { text: string; href: string })[] {
  const out: ({ text: string } | { text: string; href: string })[] = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push({ text: m[1], href: m[2] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** FAQPage JSON-LD. */
export function faqJsonLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: FAQ.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: stripLinks(f.a) },
    })),
  };
}

/** The whole Docs as markdown, for /llms-full.txt. Site-relative links become absolute. */
export function docsMarkdown(site: string): string {
  const abs = (s: string) => s.replace(/\]\((\/[^)]*)\)/g, (_m, p) => `](${site}${p})`);
  const lines = ['# EarnKit Docs', '', `> ${DOCS_INTRO}`, ''];
  for (const s of DOCS_SECTIONS) {
    lines.push(`## ${s.title}`, '');
    for (const b of s.blocks) {
      if (b.h) lines.push(`### ${b.h}`, '');
      for (const p of b.p) lines.push(abs(p), '');
    }
  }
  lines.push('## FAQ', '');
  for (const f of FAQ) lines.push(`### ${f.q}`, '', abs(f.a), '');
  return lines.join('\n');
}
