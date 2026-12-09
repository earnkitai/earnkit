/**
 * Site v1: every word and link on the home page (docs/design-docs-and-implementation-plans/site-v1-design.md). A module
 * with no imports: the page, its metadata, the JSON-LD, /llms.txt and the tests all read it.
 */

/**
 * Where every "Start earning" button goes (owner ruling): the owner's own X account. A direct-message link needs his
 * numeric account id (https://x.com/messages/compose?recipient_id=<id>); when he gives it, it goes here (the ledger's
 * owner steps). The footer's X link is EarnKit's account, `X_URL`.
 */
export const START_URL = 'https://x.com/jenilt';
/** The contact address: in /llms.txt, /earnkit.txt and the Organization data only, never in the page's visible words. */
export const CONTACT_EMAIL = 'j@earnkit.com';

export const HOME_TITLE = 'EarnKit: Earn your first dollar';
export const HOME_DESCRIPTION = 'An AI team that finds the idea, builds it and sells it with you.';

export const HOME_HERO = 'Earn your first dollar.';
export const HOME_SUB = HOME_DESCRIPTION;
export const HOME_START = 'Start earning';
export const HOME_DOCS = 'Docs';
export const HOME_BACKED = 'Backed by';
export const HOME_CLOSE = 'Ready when you are.';
export const HOME_COMPANY = 'Tokenfi Inc.';

/** The three steps, in order: the name (Kaftan) and its one sentence. */
export const HOME_STEPS = [
  { key: 'find', name: 'Find', line: 'What people will pay for.' },
  { key: 'build', name: 'Build', line: 'The smallest version of it.' },
  { key: 'sell', name: 'Sell', line: 'To the first people who need it.' },
] as const;

export const X_URL = 'https://x.com/EarnKitAI';
export const LINKEDIN_URL = 'https://www.linkedin.com/company/tokenfi-inc/';

/**
 * The footer's links, in order. `external` ones open on their own site with rel="noopener". `phoneOnly`: shown at
 * 860px and under only, where the nav's Docs pill is left out. No Privacy link: /privacy is a 404 while the `form`
 * flag is off; it comes back when that page is public (the ledger's owner steps).
 */
export const HOME_FOOT_LINKS = [
  { label: 'Docs', href: '/docs', external: false, phoneOnly: true },
  { label: 'Terms', href: '/terms', external: false, phoneOnly: false },
  { label: 'X', href: X_URL, external: true, phoneOnly: false },
  { label: 'LinkedIn', href: LINKEDIN_URL, external: true, phoneOnly: false },
] as const;

/**
 * The investors, in display order: the file under /public/investors and the size it is drawn at (the mock's optical
 * heights; the width follows the file's own shape).
 */
export const HOME_INVESTORS = [
  { name: 'The LAO', file: 'the-lao', width: 38.7, height: 34 },
  { name: 'Volt Capital', file: 'volt-capital', width: 96.6, height: 22 },
  { name: 'Galaxy', file: 'galaxy', width: 75.1, height: 24 },
  { name: 'IDEO CoLab', file: 'ideo-colab', width: 29.4, height: 36 },
  { name: 'a_capital', file: 'a-capital', width: 89.4, height: 17 },
  { name: 'Scalar Capital', file: 'scalar-capital', width: 146.4, height: 11 },
  { name: 'GCR', file: 'gcr', width: 48.2, height: 17 },
  { name: 'DeFi Alliance', file: 'defi-alliance', width: 73.5, height: 34 },
  { name: 'Block0', file: 'block0', width: 64, height: 15 },
] as const;

/** What EarnKit is, for the page's data, /llms.txt and /earnkit.txt. No results, customers, prices or autonomy claimed. */
export const HOME_ABOUT = 'EarnKit is an AI team that helps a founder find an idea, build it and sell it, to earn a first dollar.';

/**
 * The Start page, /docs/start: the three setup steps, with only what is true today. Step 2 has no instruction text
 * here: Jenil sends it to each early founder during setup.
 */
export const START_DOC = {
  title: 'Start',
  intro: 'Three steps to set up EarnKit. For now, setup is done with Jenil.',
  /** The way to Jenil, under the intro: the same link as every Start earning button. */
  start: 'Start earning',
  description: 'The three steps to set up EarnKit, done with Jenil for now: connect it, give your team its instructions, connect payments.',
  steps: [
    { title: 'Connect EarnKit', text: 'Add EarnKit to your assistant and sign in.', link: { label: 'See the install steps.', href: '/docs#install' } },
    { title: 'Give your team its instructions', text: 'Jenil sends these to each early founder during setup.' },
    { title: 'Connect payments', text: "You need a Stripe account. Payment links carry your project's tag, so each payment is counted." },
  ],
} as const;
/** The docs index's link to the Start page. */
export const DOCS_START_LINK = 'Start: the three steps';
