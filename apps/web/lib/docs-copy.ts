import { WORTH } from './worth/config';
import { ESCROW_ADDRESS, ESCROW_BASESCAN } from './site';

/**
 * The Docs, written once. Used by /docs, /llms-full.txt and the FAQPage JSON-LD.
 * Inline links use [text](url); everything else is plain text.
 */
export type DocBlock = { h?: string; p: string[] };
export type DocSection = { id: string; title: string; blocks: DocBlock[] };
export type Faq = { q: string; a: string };
/** Everything on /docs. CALLS_DOCS below while intros are off; INTROS_DOCS (docs-intros.ts) once they are on. */
export type Docs = { title: string; description: string; lede: string; intro: string; sections: DocSection[]; faq: Faq[] };


export const DOCS_INTRO =
  'Founders pay creators on X to post about what they are launching. Some creators take 15 minute video calls too. Each sets their own price, and the founder pays only after a yes, in USDC on Base.';

/** After the posts: one more thing some creators offer. Every line about money follows lib/booking/call-rules.ts. */
const CALLS: DocSection[] = [
  {
    id: 'calls',
    title: 'Calls',
    blocks: [
      {
        h: 'For founders',
        p: [
          "On [Find people](/people) you can see who takes calls, what they like to talk about and their price. Asking is free. Tell them what you'd like to talk about, in up to 280 characters.",
          "They have 72 hours to answer. They can say yes, say no, or suggest one other price, which you have 48 hours to take or leave. After a yes you have 48 hours to pay. If any of these runs out, the request closes and nothing is charged.",
          'Once you have paid, the way to their calendar is on your booking page. You book a time there, then enter it on the booking page so you both have it.',
        ],
      },
      {
        h: 'For people who take calls',
        p: [
          "[Set up your calls](/calls/start) with your X account: who you are, what people can book you for, what you'd rather not get, and your price for 15 minutes, from $50 to $100,000. You can change it or turn calls off any time on your page.",
          'You answer each request yourself: yes, no, or one other price. The first time you say yes or name another price, we ask for two things: your booking link (Calendly, Cal.com, Google Calendar, SavvyCal or TidyCal) and the wallet you want to be paid in.',
          'While your calls are on, your name, photo, bio, price and topics can be shown on EarnKit, the home page included.',
        ],
      },
      {
        h: 'The call itself',
        p: ["A call is 15 minutes, one to one. You meet on the video link your calendar booking gives you. EarnKit doesn't host calls and doesn't record them."],
      },
    ],
  },
  {
    id: 'call-price',
    title: 'What a call costs',
    blocks: [
      {
        p: [
          'The person sets the price and gets all of it. The founder pays 25% on top for EarnKit. A $200 call costs the founder $250, and the person gets $200.',
          'You pay in USDC on Base, and only after a yes. The money is then locked in an audited escrow contract, not held by EarnKit, until the call is over.',
          'The fee is only taken when the person is paid. So every refund is the full amount, fee included.',
        ],
      },
    ],
  },
  {
    id: 'call-time',
    title: 'Picking and moving the time',
    blocks: [
      {
        p: [
          'There are 14 days from the payment to pick a time, and the call can be up to 30 days after the payment. With no time after 14 days, the founder gets everything back.',
          "Usually the founder enters the time. The person can enter it too, at least 24 hours ahead. When the person enters or moves the time, the founder is asked to confirm it with That works. If the founder never confirms and nobody tells us how the call went, EarnKit looks at it before any money moves.",
          'The founder can move the call until 24 hours before it starts, and the person until it starts. The new time is always at least 24 hours away, and each side can move a call 5 times. If the founder mistyped the first time, they can correct it once in the first 30 minutes, before the call starts.',
        ],
      },
    ],
  },
  {
    id: 'call-cancel',
    title: 'Calling it off',
    blocks: [
      {
        p: [
          'The person can call it off any time before it starts. The founder gets everything back right away.',
          'The founder can call it off until 24 hours before it starts, or until it starts when the person picked the time. Everything comes back after 24 hours. Until then the person can tell us that you already had the call.',
          'If a time entered for the call was less than 48 hours away when the founder called it off, the refund comes 24 hours after that call would have ended.',
        ],
      },
    ],
  },
  {
    id: 'after-the-call',
    title: 'After the call',
    blocks: [
      {
        p: [
          'The person is paid 24 hours after the call ends, or as soon as the founder says it went fine.',
          "If someone didn't show up, either side can tell us from the start of the call until 24 hours after it ends. The other side then has 24 hours to answer. If they agree, or we don't hear from them, a founder gets everything back and a person is paid.",
          "In two cases no answer isn't enough, and EarnKit decides: the person told us, but the founder never confirmed the time; or the founder told us, but had entered the time less than 24 hours before the call.",
          'If you two remember it differently, or something else went wrong, EarnKit reads what both of you told us and decides within 7 days. If we have not decided by then, the founder gets everything back.',
          "If you had the call before a time was entered, or before the time that was, the person can say so. The founder has 24 hours to answer. If they say yes, the person is paid. If they say no or we don't hear from them, EarnKit decides.",
        ],
      },
    ],
  },
];

const POSTS: DocSection[] = [
  {
    id: 'how-it-works',
    title: 'Paid posts on X',
    blocks: [
      {
        p: ["Founders pay creators to post about what they've built."],
      },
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
    title: 'Fees for posts',
    blocks: [
      {
        p: [
          'Creators pay nothing. Founders pay 10% on top of the creator\'s price. A $180 post costs the founder $198, and the creator gets $180.',
          'Your first paid post booking has no fee.',
          'The fee is only taken when the money is released to the creator. So every refund is 100%, fee included.',
        ],
      },
    ],
  },
  {
    id: 'your-money',
    title: 'Where the money sits',
    blocks: [
      {
        p: [
          `EarnKit never holds your money, for a call or a post. Payments run through the Commerce Payments escrow on Base, an audited contract (AuthCaptureEscrow, [${ESCROW_ADDRESS}](${ESCROW_BASESCAN})), not an EarnKit wallet.`,
          'Nothing is charged until the other person says yes. When the founder pays, the USDC is locked in that contract with that person named as the receiver. From there it can only go two ways: to them, or back to the founder.',
          'A creator is paid 24h after the post goes live. When a call is paid is under [After the call](#after-the-call).',
          'For a post, refunds follow rules, not requests: a missed date or a post that is gone at 24h returns 100% automatically, fee included. A flagged post is reviewed by EarnKit and either released or refunded. Every booking links to its transactions on Basescan.',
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
    title: 'Changes and refunds for posts',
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

/** Posts, then calls, and the part for agents last. */
export const DOCS_SECTIONS: DocSection[] = [...POSTS.slice(0, -1), ...CALLS, ...POSTS.slice(-1)];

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
  {
    q: 'What does a call cost?',
    a: 'The price on the person\'s page, plus 25% for EarnKit. A $200 call costs $250. Asking is free, and you only pay after a yes.',
  },
  {
    q: "What if they don't show up?",
    a: "Tell us on the booking page within 24 hours of the end of the call. If they agree, or usually if we don't hear from them within 24 hours, you get everything back, fee included. If you two remember it differently, EarnKit decides within 7 days, or you get everything back.",
  },
  {
    q: 'Does EarnKit record calls?',
    a: "No. EarnKit doesn't host calls or record them. You meet on the video link your calendar booking gives you.",
  },
  {
    q: 'Can we talk again after the call?',
    a: "Of course. You don't need EarnKit for that. If you'd like to book through EarnKit again, you can.",
  },
];

export const CALLS_DOCS: Docs = {
  title: 'Docs',
  description: 'How paid posts on X work: what they cost, where the money sits, refunds and when creators are paid. Calls too.',
  lede: 'Everything you may want to check before you book or get booked.',
  intro: DOCS_INTRO,
  sections: DOCS_SECTIONS,
  faq: FAQ,
};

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
export function faqJsonLd(faq: Faq[] = FAQ) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: stripLinks(f.a) },
    })),
  };
}

/** The whole Docs as markdown, for /llms-full.txt. Site-relative links become absolute. */
export function docsMarkdown(site: string, docs: Docs = CALLS_DOCS): string {
  const abs = (s: string) => s.replace(/\]\((\/[^)]*)\)/g, (_m, p) => `](${site}${p})`);
  const lines = ['# EarnKit Docs', '', `> ${docs.intro}`, ''];
  for (const s of docs.sections) {
    lines.push(`## ${s.title}`, '');
    for (const b of s.blocks) {
      if (b.h) lines.push(`### ${b.h}`, '');
      for (const p of b.p) lines.push(abs(p), '');
    }
  }
  lines.push('## FAQ', '');
  for (const f of docs.faq) lines.push(`### ${f.q}`, '', abs(f.a), '');
  return lines.join('\n');
}
