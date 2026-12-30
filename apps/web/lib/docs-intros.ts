import { DOCS_SECTIONS, FAQ, type Docs, type DocSection, type Faq } from './docs-copy';
import { INTRO_PRICE } from './intro-terms';

/**
 * The Docs while intros are on (introsOn): intros first, posts by creators as the extra, and the rules of calls only for whoever
 * booked one before. While they are off, docs-copy.ts alone. The rules behind the lines are in lib/intros and in
 * docs/design-docs-and-implementation-plans/v8.1-intros-design.md.
 */
const PRICE = `$${INTRO_PRICE}`;
const BANKS = 'Banks usually take 5 to 10 business days.';

const INTROS: DocSection[] = [
  {
    id: 'intros',
    title: 'Intros',
    blocks: [
      {
        h: 'For founders',
        p: [
          "[Tell us who you'd love to meet](/intro), which one you are, what you build and what you need. It takes a minute, and it's free.",
          "When we find someone, we ask them first. If they'd like to meet you, we email you. You see what they do and the size of their team. If they need what you build, you also see that, and when they're choosing. Then you decide.",
          `If you'd like to meet them, you pay ${PRICE} and see who it is. Tell us when you're ready, and we introduce you both by email. You can add your booking link, so they can pick a time.`,
          'You can have three intros open at a time.',
        ],
      },
      {
        h: 'For the person you meet',
        p: [
          "It's free for them, and nobody is paid to say yes. They see who you are and what you build, and then say yes or no. If it's no, or they don't answer, you won't learn who it was.",
          'We ask nobody about more than one new founder in two weeks.',
        ],
      },
      {
        h: 'How long each step stays open',
        p: ['They have 7 days to answer, and after a yes you have 7 days to pay. If either runs out, the intro closes and nothing is charged.'],
      },
    ],
  },
  {
    id: 'intro-price',
    title: 'What an intro costs',
    blocks: [
      {
        p: [
          `Asking is free. A meeting is ${PRICE}, and you pay only after that person said yes.`,
          "You pay by card, in US dollars, on a page run by Stripe. Your card number never reaches EarnKit.",
        ],
      },
    ],
  },
  {
    id: 'intro-refunds',
    title: 'Getting your money back',
    blocks: [
      {
        p: [
          `Not the right person? Tell us before we introduce you, and you get all ${PRICE} back.`,
          `Introduced, but the two of you didn't meet? Tell us, and you can have all ${PRICE} back. We check with the other person first, which takes at most 3 days.`,
          "Your first refund goes out by itself: right away when it's not the right person, and when you didn't meet, as soon as they say the same or 3 days pass without an answer.",
          "If they tell us you did meet, or we can't ask them, we have a look before we decide. We also have a look at any later refund first.",
          "If that person stops our emails before we could introduce you, you can have everything back too, and it doesn't count as your first.",
          `The money goes back to the card you paid with. ${BANKS}`,
          'Once you tell us that you two met, the payment is final.',
        ],
      },
    ],
  },
  {
    id: 'who-sees-what',
    title: 'What each of you sees',
    blocks: [
      {
        p: [
          'The person we ask sees your name, photo, website and X handle, which one you are and what you build.',
          "Before you pay, you see what they do and the size of their team. If they told us they need what you build, you also see that, and when they're choosing. Once you've paid, you see their name, photo, website and X handle.",
          'The introduction is one email to you both, so from then on you have each other\'s email address.',
          '"Show me on EarnKit" is off until you turn it on. Once we’ve had a look, your name, photo, which one you are and your company can be on our home page. What you need or look for is never shown there.',
        ],
      },
    ],
  },
  {
    id: 'intro-emails',
    title: 'Your answers and emails',
    blocks: [
      {
        p: [
          "We read your website to draft one line about what you make. An AI from Anthropic writes it, and only you see it until you confirm it. The same AI gets your answers, without your name or address, to suggest introductions. Nobody is asked before we've had a look ourselves.",
          'You can change what you need, and turn "Show me on EarnKit" or our emails off, in [Your intros](/intros).',
          "Every email we send to you alone has a link to stop them. After that we won't introduce you to anyone. If you've paid us, we still write about your money.",
        ],
      },
    ],
  },
];

const intro = 'EarnKit introduces founders to people who already want what they build. Asking is free. Creators on X set their price for posts too.';
const of = (id: string) => DOCS_SECTIONS.find((s) => s.id === id)!;

const ABOUT_POSTS = "Creators sell posts on X here too, each at their own price. From here on, this page is about posts.";
/** The posts' sections as they are, without a word about calls. */
const POSTS: DocSection[] = ['how-it-works', 'fees', 'your-money', 'prices-and-reach', 'posting-on-x', 'changes-and-refunds'].map(of).map((s) => {
  if (s.id === 'how-it-works') return { ...s, blocks: [{ p: [ABOUT_POSTS] }, ...s.blocks.slice(1)] };
  if (s.id !== 'your-money') return s;
  return {
    ...s,
    title: 'Where the money for a post sits',
    blocks: s.blocks.map((b) => ({
      ...b,
      p: b.p.map((p) => p.replace('EarnKit never holds your money, for a call or a post.', 'EarnKit never holds the money for a post.').replace(' When a call is paid is under [After the call](#after-the-call).', '').replace(/^For a post, refunds/, 'Refunds')),
    })),
  };
});

const AGENTS: DocSection = {
  id: 'for-agents',
  title: 'For agents',
  blocks: [
    {
      p: [
        'Connect EarnKit to Claude, or to any other assistant, at https://earnkit.com/mcp. No sign-in.',
        "Ask it for an intro in your own words. You get a link with your answers filled in: look them over, add your website and email, and send it. Until you do, we don't save them and nobody is asked. News comes by email.",
        'Two tools, and neither changes anything: get_intro (meet, kind, builds, needs) returns that link, and find_creators (query, topic, max_price) lists creators with their reach, prices and page.',
        'Claude Code: claude mcp add --transport http earnkit https://earnkit.com/mcp',
        'Other clients: {"mcpServers": {"earnkit": {"type": "http", "url": "https://earnkit.com/mcp"}}}',
        '[llms.txt](/llms.txt) and [llms-full.txt](/llms-full.txt) describe EarnKit for answer engines.',
      ],
    },
  ],
};

/** One section, so that nobody who comes for an intro reads four of them. */
const CALLS_BEFORE: DocSection = {
  id: 'calls',
  title: 'Calls booked before',
  blocks: [
    { p: ["EarnKit doesn't offer paid calls any more. If you have one booked, nothing changes, and these are its rules."] },
    ...['call-price', 'call-time', 'call-cancel', 'after-the-call'].map(of).map((s) => ({ h: s.title, p: s.blocks.flatMap((b) => b.p) })),
  ],
};

const INTRO_FAQ: Faq[] = [
  {
    q: 'What does an intro cost?',
    a: `Asking is free. A meeting is ${PRICE}, and you pay only after that person said yes to meeting you. It's free for them.`,
  },
  {
    q: "What if they're not the right person?",
    a: `Tell us before we introduce you, and you get all ${PRICE} back. ${BANKS}`,
  },
  {
    q: "What if we don't meet?",
    a: `Tell us it didn't happen. We check with the other person, which takes at most 3 days, and then you can have all ${PRICE} back. If they say you met, we have a look ourselves. ${BANKS}`,
  },
  {
    q: 'Will they become a customer?',
    a: "We can't promise that. They've said yes to meeting you, and what comes of it is up to the two of you.",
  },
  {
    q: 'Can I see who it is before I pay?',
    a: "You see what they do and the size of their team, and when they're choosing if they need what you build. Their name and links show once you've paid, and if they're not the right person, you get your money back.",
  },
  {
    q: 'Do I need an X account?',
    a: 'No. You can continue with X, or use your email.',
  },
];
/** The questions about posts, each saying that it is about posts. */
const SAID: Record<string, string> = { 'Can I use EarnKit outside the US?': 'Can I book creators outside the US?', 'Why Base?': 'Why are posts paid on Base?' };
const POST_FAQ = FAQ.slice(FAQ.findIndex((f) => f.q.startsWith('How much should I charge'))).map((f) => ({ ...f, q: SAID[f.q] ?? f.q }));

export const INTROS_DOCS: Docs = {
  title: 'Docs',
  description: 'How intros on EarnKit work: what they cost, when you get your money back and what each side sees. Paid posts on X too.',
  lede: 'Everything you may want to check before you meet someone or book a post.',
  intro,
  sections: [...INTROS, ...POSTS, AGENTS, CALLS_BEFORE],
  faq: [...INTRO_FAQ, ...POST_FAQ],
};
