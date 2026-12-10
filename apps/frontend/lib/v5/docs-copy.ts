/**
 * Site v1.4: every word and link on /docs, the guide to the product (docs/design-docs-and-implementation-plans/
 * site-v1-4-docs.md). The page, its metadata and the tests read it. Outcomes only: what a founder gets and does, never
 * how it is built. Nothing here is a number, a customer or a feature beyond what is true on 10 December 2026.
 */
import { HOME_FOOT_LINKS, START_URL } from './home-copy';

export const DOCS_TITLE = 'How EarnKit works';
export const DOCS_META_TITLE = `${DOCS_TITLE} · EarnKit`;
export const DOCS_DESCRIPTION = 'What EarnKit does, how a day goes, what you need and how to start.';
/** The line under the title. */
export const DOCS_SUB = 'A short guide to what EarnKit does, what you need and how to start.';
/** The nav's way back to the home page (the wordmark's label). */
export const DOCS_HOME_LABEL = 'EarnKit home';

/** Where the grant tool's own docs are (the install steps, the record sign-in, the reader note). */
export const GRANT_DOCS = '/grants/docs';

/** The sections, in page order. `id` is the section's anchor. */
export const DOCS_WHAT = {
  id: 'what',
  title: 'What EarnKit does',
  text: [
    'EarnKit does the selling work for your project and hands you what to send each day.',
    'You get one brief a day through your own assistant. It holds messages to people you already know, one post, and grant applications that fit your project, all already written.',
    'You edit them and send them from your own accounts.',
  ],
} as const;

export const DOCS_DAY = {
  id: 'day',
  title: 'How a day goes',
  steps: [
    { name: 'Your brief arrives', text: 'Once a day your assistant brings you the brief: messages to people you already know, one post, and any grant applications that fit.' },
    { name: 'You edit and send', text: 'Everything is already written. You change what you want and send it from your own accounts.' },
    { name: 'EarnKit keeps the record', text: 'EarnKit keeps the record of who you reached and reads the payments in your Stripe account.' },
  ],
} as const;

export const DOCS_NEED = {
  id: 'need',
  title: 'What you need',
  items: [
    { name: 'A live project', text: 'It should be something people can use today.' },
    { name: 'A Stripe account', text: 'EarnKit reads your payments from it.' },
    { name: 'Grok Bot', text: 'The brief comes through your own assistant, and today that is Grok Bot only.' },
  ],
} as const;

/** `id` is "start": /docs/start redirects to it. */
export const DOCS_BEGIN = {
  id: 'start',
  title: 'How to start',
  text: [
    "Setup is done with Jenil, EarnKit's founder, on calls. Press the button below to open a conversation with him on X.",
    'The first cohort of 10 founders is free and starts on Monday 21 December 2026.',
  ],
  href: START_URL,
} as const;

export const DOCS_TRACKS = {
  id: 'tracks',
  title: 'What it keeps track of',
  items: ['Who you reached.', 'Who replied, as you report it.', 'Your payments, checked against your Stripe account.'],
} as const;

export const DOCS_NOT = {
  id: 'limits',
  title: 'What it does not do',
  text: [
    'EarnKit does not send anything for you. You send every message and every post yourself, from your own accounts.',
    'It does not guarantee customers.',
  ],
} as const;

export const DOCS_STANDS = {
  id: 'status',
  title: 'Where it stands',
  text: [
    'EarnKit went live on 9 December 2026. Its founder is its first user, and it has no customers yet.',
    'The first cohort of 10 founders starts on Monday 21 December 2026.',
  ],
} as const;

/** The questions, five at most. */
export const DOCS_QUESTIONS = {
  id: 'questions',
  title: 'Questions',
  items: [
    { q: 'Is it free?', a: 'Yes. The first cohort of 10 founders is free.' },
    { q: 'What is Grok Bot?', a: 'Grok Bot is the assistant your daily brief comes through. It is the only assistant EarnKit works with today, and Jenil sets it up with you on a call.' },
    { q: 'What does EarnKit see of my Stripe account?', a: 'It reads your payments so it can count them. It never charges or refunds anyone.' },
    { q: 'Can I stop?', a: 'Yes. You can stop at any time by telling Jenil.' },
    { q: 'Who is behind it?', a: 'Jenil is the founder. EarnKit is a product of Tokenfi Inc.' },
  ],
} as const;

/**
 * The way to the grant tool's docs, which stood at /docs until site v1.4. Each row's `id` is an anchor of that old
 * page, so an old link to /docs#install, /docs#record or /docs#verifier lands on the row that says where it went.
 */
export const DOCS_GRANT_TOOL = {
  id: 'grant-tool',
  title: 'The grant tool',
  rows: [
    { id: 'install', text: "Looking for the grant tool's install steps? They are on the grant docs page now.", link: 'Open the install steps', href: `${GRANT_DOCS}#install` },
    { id: 'record', text: 'The sign-in for your grant record is on that page too.', link: 'Go to the record sign-in', href: `${GRANT_DOCS}#record` },
    { id: 'verifier', text: 'The note on EarnKit-verifier, the reader that checks program pages, has moved there as well.', link: 'Read about the reader', href: `${GRANT_DOCS}#verifier` },
  ],
} as const;

/** The footer's links on /docs: the home page's, without the phone's Docs link (this is the docs page), with the grant tool's page first. */
export const DOCS_FOOT_LINKS = [
  { label: 'Grants', href: '/grants', external: false, phoneOnly: false },
  ...HOME_FOOT_LINKS.filter((l) => l.href !== '/docs'),
] as const;
