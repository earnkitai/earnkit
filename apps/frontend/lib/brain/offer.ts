/**
 * Brain v1 C1: the offer and seller fields a role reports with an `offer_set` event, and what the terms page still
 * needs. Pure: `readOffer` checks a payload and returns the fields as they are stored; report.ts writes them to the
 * project row under its lock.
 *
 * Every field is optional in one event, so an offer can be reported in parts. A key outside the list is refused by
 * name. The two Stripe key-name columns are not fields here: no tool caller can write them.
 *
 * The terms page (/t/<slug>) is public, on EarnKit's own domain, and shows a third party's words, so every field is
 * read as something a phishing page would try (Phase C fix round):
 * - Text (`product_name`, `promise`, `seller_legal_name`, `seller_country`, `governing_law`) is plain text: no control
 *   character, one line except `promise`, no < > [ ], no invisible or private-use character (Unicode Cf, Co, Cn,
 *   Cs, and the Hangul fillers), no emoji or other pictograph, at least one letter or digit, and Latin letters only
 *   for now (one script, so no look-alike letter of another script can spell a name).
 * - No web address: `://`, `//`, `@` and `www.` are refused in every text field, and in `product_name`, `promise`
 *   and `seller_country` so is a `word.tld` shape whose last part is a common web ending (WEB_ENDINGS: com, io, app
 *   and the like), so "Node.js", "Next.js" and "v2.0" pass.
 * - No official-sounding words (D2 review). A brand word (TEXT_BRAND_WORDS: earnkit, stripe, paypal) is refused
 *   anywhere in any text field, read over the text folded to letters and digits (NFKC, lower-case), however it is
 *   spaced. `tokenfi` is refused in a slug only: the owner sells as Tokenfi Inc. A trust word (projects.ts
 *   TRUST_WORDS: official, verified, secure, login, payment and the rest) is refused in `product_name` only, and only
 *   as a whole word (look-alike digits read as letters, a final s allowed): "Secure Checkout" is refused, "Blog
 *   Insights", "Accounting Helper" and "Badminton Club" are not. `seller_legal_name` is a fact the founder cannot
 *   reword, so no trust word is refused in it: "Smith Accounting LLC" is a seller.
 * - The signs ™, ® and © (trade mark, registered, copyright) are allowed in `product_name` and
 *   `seller_legal_name`: they are kept as written and left out of every other check.
 * - `period` is `once`: v1 verifies one-time payments only, so `month` and `year` are refused (deferred item D5).
 *   The column and the terms page keep all three, so nothing needs a migration later.
 * - `seller_country` is letters, spaces, hyphens, apostrophes and full stops; `governing_law` the same and commas.
 * - `seller_contact` is an email address and nothing else, with no character that could add a header to a mailto
 *   link. The page shows it as text beside a mailto link built from its encoded parts.
 * - `payment_link_url` is https on the host buy.stripe.com exactly, written in plain ASCII.
 * - `currency` is one of CURRENCIES (projects.ts); `delivery_days` is 1 to 30.
 *
 * Rules that need the project are checked in guards.ts: a project in stage `killed` takes no offer; `sensitive_data`,
 * once true, goes back to false only after a `privacy_review_logged` event; and once the project has its first send,
 * a change to a field the page shows needs a founder_yes for the gate `offer_change` from the last 7 days.
 */
import { HIDDEN, STACKED, sentLength } from './plain';
import { CURRENCIES, OWN_BRAND_WORDS, TRUST_WORDS, allowedCurrency, type Project } from './projects';

/** The periods the schema and the terms page know. Only `once` can be set through `offer_set` in v1 (ONE_TIME_ONLY). */
export const PERIODS = ['once', 'month', 'year'] as const;
export type Period = (typeof PERIODS)[number];
/** What an `offer_set` with a repeating price is refused with: a repeating payment cannot be verified in v1. */
export const ONE_TIME_ONLY = 'v1 verifies one-time payments only. Set a one-time price.';
/**
 * The brand words no text on the page may hold. Not the slug list (projects.ts BRAND_WORDS): `tokenfi` is refused as
 * a slug but is a real seller's name.
 */
export const TEXT_BRAND_WORDS: readonly string[] = ['earnkit', 'stripe', 'paypal'];
/** v1.1: an EarnKit owner account may name EarnKit itself in its offer; the payment brands stay refused for everyone. */
const OWNER_TEXT_BRAND_WORDS = TEXT_BRAND_WORDS.filter((w) => !OWN_BRAND_WORDS.includes(w));
/** Who sends the offer. `owner`: an EarnKit owner account (projects.ts `isOwnerGithubId`). */
export type OfferBy = { owner?: boolean };
/** The last parts that make `word.tld` read as a web address. */
export const WEB_ENDINGS: readonly string[] = [
  'com', 'net', 'org', 'io', 'co', 'app', 'dev', 'ai', 'xyz', 'me', 'info', 'biz', 'link', 'shop', 'site', 'online', 'store', 'page', 'gg', 'so', 'to', 'ly', 'us', 'uk', 'in',
  'sh', 'cc', 'tv', 'eu', 'de', 'fr', 'es', 'nl', 'ca', 'au', 'ru', 'cn', 'jp', 'br', 'ch', 'se', 'pl', 'it', 'club', 'top', 'live', 'pro', 'cloud', 'tech', 'fun', 'vip', 'click', 'finance', 'money', 'pay',
];

/** The fields an `offer_set` may carry, as they are stored on the project row. */
export type OfferFields = {
  product_name?: string;
  promise?: string;
  price_cents?: number;
  currency?: string;
  period?: Period;
  delivery_days?: number;
  payment_link_url?: string;
  seller_legal_name?: string;
  seller_country?: string;
  seller_contact?: string;
  governing_law?: string;
  sensitive_data?: boolean;
};
export const OFFER_FIELDS = [
  'product_name', 'promise', 'price_cents', 'currency', 'period', 'delivery_days', 'payment_link_url',
  'seller_legal_name', 'seller_country', 'seller_contact', 'governing_law', 'sensitive_data',
] as const satisfies readonly (keyof OfferFields)[];
/** What the terms page cannot render without. */
export const TERMS_REQUIRED = [
  'product_name', 'promise', 'price_cents', 'currency', 'delivery_days', 'seller_legal_name', 'seller_country', 'seller_contact', 'governing_law',
] as const satisfies readonly (keyof OfferFields)[];

/**
 * The fields the terms page shows. A change to one of them moves `offer_set_at` (the page's date), and after the
 * project's first send needs the founder's yes for the gate OFFER_CHANGE_GATE.
 */
export const PAGE_FIELDS = [
  'product_name', 'promise', 'price_cents', 'currency', 'period', 'delivery_days', 'seller_legal_name', 'seller_country', 'seller_contact', 'governing_law',
] as const satisfies readonly (keyof OfferFields)[];
/** The page fields of `fields` whose value differs from the project's. Pure. */
export function changedPageFields(fields: OfferFields, project: Pick<Project, (typeof PAGE_FIELDS)[number]>): string[] {
  return PAGE_FIELDS.filter((f) => f in fields && fields[f] !== undefined && fields[f] !== project[f]);
}

export const PRICE_MIN_CENTS = 50;
export const PRICE_MAX_CENTS = 10_000_000;
export const DELIVERY_DAYS_MAX = 30;
export const URL_MAX = 500;
export const CONTACT_MAX = 200;
/** The longest each text field may be. */
export const TEXT_MAX = { product_name: 80, promise: 500, seller_legal_name: 120, seller_country: 60, governing_law: 80 } as const;
export type TextField = keyof typeof TEXT_MAX;
const TEXT_FIELDS = Object.keys(TEXT_MAX) as TextField[];

/** The gates whose trusted `founder_yes` allows an offer: the first-offer card, by its own name or as the move it opens. */
export const OFFER_GATES: readonly string[] = ['first_offer'];
export const NO_OFFER_YES = `no founder yes for the gate "${OFFER_GATES[0]}" from an earlier report in this stage: report the tap, then report offer_set in the next report`;
export const KILLED_OFFER = 'this project is stopped and takes no offer: move it to validate first (founder_yes with gate "killed>validate", then stage_change)';
export const SENSITIVE_STAYS = 'sensitive_data can be set back to false only after a privacy_review_logged event: report the privacy review first';
/** The gate whose founder_yes, at most OFFER_CHANGE_MAX_AGE_MS old, allows a change to the page after the first send. */
export const OFFER_CHANGE_GATE = 'offer_change';
export const OFFER_CHANGE_MAX_AGE_MS = 7 * 24 * 3_600_000;
export const NO_OFFER_CHANGE_YES = `the offer changes after the first send: report the founder's tap for the gate "${OFFER_CHANGE_GATE}" (it counts once, for 7 days), then report offer_set in the next report`;
/** What a text that reads as EarnKit's, Stripe's or any official page is refused with. */
export const OFFICIAL_TEXT_LINE = "That text reads like an official or payment page. Use the product's and seller's own names.";
export const LATIN_ONLY = 'Latin letters only for now';
export const EMPTY_OFFER = `offer_set needs at least one field in payload: ${OFFER_FIELDS.join(', ')}`;

/** Where a project's terms page is. v1 serves the path only; a host per project is deferred. */
export const termsUrl = (slug: string): string => `https://earnkit.com/t/${slug}`;

/**
 * C0 and C1 control characters and DEL, the Unicode line and paragraph separators, and the marks that reorder text
 * (a seller name must read on the page the way it was written). Tab and newline are in it: `promise` has its
 * newlines taken out before the check.
 */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const BRACKET = /[<>[\]]/;
/**
 * Characters that do not show, or show as a picture: format characters (zero-width space and joiners, soft hyphen),
 * private-use, unassigned and surrogate code points, the Hangul fillers that render as blank, and pictographs.
 */
const UNSEEN = /[\p{Cf}\p{Co}\p{Cn}\p{Cs}\u3164\u115F\u1160\p{Extended_Pictographic}]/u;
/** A space that is not the plain one (a no-break, thin, hair or ideographic space and the like): it hides a word break, so "ya ml.net" reads as yaml.net. */
const ODD_SPACE = /[^\S \t\n\r\f\v\ufeff]/u;
/** Characters that read as a full stop and are not one: the one dot leader, the ideographic and half-width stops, the full-width stop, the middle dot. */
const ODD_DOT = /[\u2024\u3002\uff0e\uff61\u00b7]/u;
const LETTER = /\p{L}/gu;
const LATIN = /^\p{Script=Latin}$/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** A web address, or the start of one, in any text field. */
const LINK = /https?:\/\/|:\/\/|\/\/|@|www\./i;
/** A `word.tld` shape: a letter or digit, a full stop, then a common web ending as a whole word. "Node.js", "v2.0", "Inc." and "U.S." are not one. */
const DOMAIN = new RegExp(`[\\p{L}\\p{N}]\\.(?:${WEB_ENDINGS.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
/** The only names with a web ending that are no address: technology names, as whole words, in any case. Nothing else is exempt. */
export const TECH_NAMES: readonly string[] = ['asp.net', 'vb.net', 'ado.net', 'ml.net'];
/**
 * Whether a text holds a `word.tld` shape, in any case ("evil.net", "EVIL.COM", "Evil.Net/pay"). A word that is
 * exactly one of TECH_NAMES is not one ("ASP.NET migration audit"; punctuation around the word is not part of it),
 * and a bare ".NET" never was, having no name before its dot. "asp.net.evil.io" and "myasp.net" are addresses. Pure.
 */
export function holdsDomain(s: string): boolean {
  return s.split(/\s+/u).some((word) => !TECH_NAMES.includes(word.replace(/^[("']+|[)"'.,;:!?]+$/g, '').toLowerCase()) && DOMAIN.test(word));
}
/** The fields where a `word.tld` shape is refused too; a legal name and a governing law may hold "Inc." or "U.S.". */
const NO_DOMAIN: readonly TextField[] = ['product_name', 'promise', 'seller_country'];
/** The field where a trust word is refused, as a whole word. A promise may say "support by email"; a legal name is a fact. */
const NO_TRUST_WORDS: readonly TextField[] = ['product_name'];
/** The fields that may carry a trade mark, registered or copyright sign. */
const SIGNS_ALLOWED: readonly TextField[] = ['product_name', 'seller_legal_name'];
const SIGNS = /[\u2122\u00ae\u00a9]/g;
const LOOKALIKE: Readonly<Record<string, string>> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't' };
/** The whole of `seller_country`: Latin letters, spaces, hyphens, apostrophes and full stops; `governing_law` adds commas. */
const PLACE: Partial<Record<TextField, RegExp>> = { seller_country: /^[\p{Script=Latin} .'-]+$/u, governing_law: /^[\p{Script=Latin} .,'-]+$/u };
const PLACE_WORDS: Partial<Record<TextField, string>> = {
  seller_country: 'letters, spaces, hyphens, apostrophes and full stops only, like United Kingdom',
  governing_law: 'letters, spaces, hyphens, apostrophes, full stops and commas only, like England and Wales',
};

/** Text as the word lists read it: NFKC, lower-case, everything that is not a letter or a digit dropped. Pure. */
export const foldText = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** The words of a text: split where it has anything but a letter or digit, lower-case, look-alike digits read as letters. Pure. */
export const wordsOf = (s: string): string[] =>
  s.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '').map((w) => w.replace(/[013457]/g, (d) => LOOKALIKE[d]));
/**
 * Whether a text holds a brand word anywhere, however it is spaced or cased, or (in `product_name`) a trust word as a
 * whole word, with or without a final s. Pure.
 */
export function readsAsOfficial(field: TextField, text: string, by: OfferBy = {}): boolean {
  const folded = foldText(text);
  if ((by.owner === true ? OWNER_TEXT_BRAND_WORDS : TEXT_BRAND_WORDS).some((w) => folded.includes(w))) return true;
  return NO_TRUST_WORDS.includes(field) && wordsOf(text).some((word) => TRUST_WORDS.some((w) => word === w || word === `${w}s`));
}

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };
const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** One text field as stored (trimmed; `promise` keeps its line breaks as \n), or why it is refused. Pure. */
function readText(field: TextField, v: unknown, by: OfferBy = {}): Read<string> {
  const max = TEXT_MAX[field];
  const shape = `payload.${field} is plain text of 1 to ${max} characters`;
  if (typeof v !== 'string') return bad(shape);
  const multi = field === 'promise';
  const s = (multi ? v.replace(/\r\n?/g, '\n') : v).trim();
  // Brain v2.3: the size is what a reply sends (a quote or a line break counts as two), and hidden text is refused.
  if (s.length < 1 || sentLength(s) > max) return bad(shape);
  if (ODD_SPACE.test(s)) return bad(`payload.${field} holds a space that is not a plain space: send plain text with ordinary spaces`);
  if (ODD_DOT.test(s)) return bad(`payload.${field} holds a character that reads as a full stop and is not one: use a plain full stop`);
  if (CONTROL.test(multi ? s.replace(/\n/g, '') : s)) return bad(`payload.${field} holds a control character${multi ? '' : ' or a line break'}: send plain text${multi ? '' : ' on one line'}`);
  if (BRACKET.test(s)) return bad(`payload.${field} holds < > [ or ]: send plain text without them`);
  // The trade mark, registered and copyright signs stay in what is stored; every check below reads the text without them.
  const read = SIGNS_ALLOWED.includes(field) ? s.replace(SIGNS, '') : s;
  if (UNSEEN.test(read)) return bad(`payload.${field} holds an invisible character or an emoji: send plain text`);
  if (HIDDEN.test(read) || STACKED.test(read)) return bad(`payload.${field} holds a character that does not show, or stacked marks: send plain visible text`);
  if (!LETTER_OR_DIGIT.test(read)) return bad(`payload.${field} needs at least one letter or digit`);
  if ((read.match(LETTER) ?? []).some((c) => !LATIN.test(c))) return bad(`payload.${field}: ${LATIN_ONLY}`);
  if (LINK.test(read) || (NO_DOMAIN.includes(field) && holdsDomain(read))) return bad(`payload.${field} holds a web address: the terms page carries no link but the seller's contact`);
  const place = PLACE[field];
  if (place && !place.test(read)) return bad(`payload.${field} is ${PLACE_WORDS[field]}`);
  if (readsAsOfficial(field, read, by)) return bad(`payload.${field}: ${OFFICIAL_TEXT_LINE}`);
  return { ok: true, value: s };
}

/** The one host a payment link may be on. */
export const PAYMENT_LINK_HOST = 'buy.stripe.com';
const PAYMENT_LINK_SHAPE = `payload.payment_link_url is a Stripe payment link: an https address on ${PAYMENT_LINK_HOST}`;
/**
 * A Stripe payment link as stored, or why it is refused. The text itself must be plain ASCII and start
 * `https://buy.stripe.com/` (so a host written with another script's full stop, which a URL parser would read as
 * the same host, is refused), and the parsed address must agree: https, that host exactly, no user name, password
 * or port. Pure.
 */
export function readPaymentLink(v: unknown): Read<string> {
  if (typeof v !== 'string') return bad(PAYMENT_LINK_SHAPE);
  const s = v.trim();
  if (s.length > URL_MAX || !/^[\x21-\x7e]+$/.test(s) || /[<>[\]"'`\\]/.test(s) || !s.toLowerCase().startsWith(`https://${PAYMENT_LINK_HOST}/`)) return bad(PAYMENT_LINK_SHAPE);
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return bad(PAYMENT_LINK_SHAPE);
  }
  const plain = url.protocol === 'https:' && url.hostname === PAYMENT_LINK_HOST && url.username === '' && url.password === '' && url.port === '';
  return plain ? { ok: true, value: url.href } : bad(PAYMENT_LINK_SHAPE);
}

/**
 * An email address the page will link: letters, digits and . _ + - before the @ (starting with a letter or digit),
 * then a host of dotted labels. No %, quote, space, ?, & or any other character that could add a header to a mailto
 * link or end the address early.
 */
const EMAIL = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
/** Whether a stored contact is an email address the page may link. Pure. */
export const isEmail = (contact: string): boolean => EMAIL.test(contact) && !contact.includes('..');
const CONTACT_SHAPE = `payload.seller_contact is an email address, like ada@example.com, at most ${CONTACT_MAX} characters`;
/** The seller's contact as stored: an email address. A web address is not a contact. Pure. */
export function readContact(v: unknown): Read<string> {
  if (typeof v !== 'string') return bad(CONTACT_SHAPE);
  const s = v.trim();
  if (s.length < 1 || s.length > CONTACT_MAX || !isEmail(s)) return bad(CONTACT_SHAPE);
  return { ok: true, value: s };
}
/** The mailto address of a checked contact, each part encoded, so nothing in it can add a header. Pure. */
export function mailto(contact: string): string {
  const at = contact.lastIndexOf('@');
  return `mailto:${encodeURIComponent(contact.slice(0, at))}@${encodeURIComponent(contact.slice(at + 1))}`;
}

const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/**
 * The fields of an `offer_set` payload as they are stored, or the first reason it is refused. A key outside
 * OFFER_FIELDS is refused by name; so is a payload with no field. Pure.
 */
export function readOffer(payload: Record<string, unknown>, by: OfferBy = {}): { ok: true; fields: OfferFields } | { ok: false; reason: string } {
  const unknown = Object.keys(payload).filter((k) => !(OFFER_FIELDS as readonly string[]).includes(k));
  if (unknown.length > 0) return bad(`offer_set does not take payload.${unknown.slice(0, 5).map((k) => k.slice(0, 40)).join(', payload.')}: the fields are ${OFFER_FIELDS.join(', ')}`);
  const sent = Object.entries(payload).filter(([, v]) => v !== undefined);
  if (sent.length === 0) return bad(EMPTY_OFFER);
  const p = Object.fromEntries(sent);
  const fields: OfferFields = {};
  for (const field of TEXT_FIELDS) {
    if (!(field in p)) continue;
    const read = readText(field, p[field], by);
    if (!read.ok) return read;
    fields[field] = read.value;
  }
  if ('price_cents' in p) {
    if (!whole(p.price_cents, PRICE_MIN_CENTS, PRICE_MAX_CENTS)) return bad(`payload.price_cents is a whole number from ${PRICE_MIN_CENTS} to ${PRICE_MAX_CENTS}, in the currency's smallest unit (4900 is 49.00)`);
    fields.price_cents = p.price_cents;
  }
  if ('currency' in p) {
    const currency = typeof p.currency === 'string' ? allowedCurrency(p.currency) : null;
    if (currency === null) return bad(`payload.currency is one of ${CURRENCIES.join(', ')}`);
    fields.currency = currency;
  }
  if ('period' in p) {
    // A repeating price cannot be verified in v1: a payment link's tag reaches only the checkout session, and a
    // subscription session has no one-off payment (money.ts).
    if (p.period === 'month' || p.period === 'year') return bad(ONE_TIME_ONLY);
    if (p.period !== 'once') return bad(`payload.period is once: ${ONE_TIME_ONLY}`);
    fields.period = 'once';
  }
  if ('delivery_days' in p) {
    if (!whole(p.delivery_days, 1, DELIVERY_DAYS_MAX)) return bad(`payload.delivery_days is a whole number from 1 to ${DELIVERY_DAYS_MAX}`);
    fields.delivery_days = p.delivery_days;
  }
  if ('payment_link_url' in p) {
    const read = readPaymentLink(p.payment_link_url);
    if (!read.ok) return read;
    fields.payment_link_url = read.value;
  }
  if ('seller_contact' in p) {
    const read = readContact(p.seller_contact);
    if (!read.ok) return read;
    fields.seller_contact = read.value;
  }
  if ('sensitive_data' in p) {
    if (typeof p.sensitive_data !== 'boolean') return bad('payload.sensitive_data is true or false');
    fields.sensitive_data = p.sensitive_data;
  }
  return { ok: true, fields };
}

/** The fields the terms page still needs, in TERMS_REQUIRED order. Pure. */
export function missingTermsFields(project: Partial<Record<(typeof TERMS_REQUIRED)[number], unknown>>): string[] {
  return TERMS_REQUIRED.filter((f) => project[f] === null || project[f] === undefined || project[f] === '');
}

/**
 * What an `offer_set` result says: what the terms page still needs, its address once it needs nothing, and the
 * project's payment tag, which the payment link must carry as metadata `earnkit_project` (money.ts).
 */
export type OfferStatus = { missing: string[]; terms_url?: string; payment_tag: string };
export function offerStatus(project: Pick<Project, 'slug' | 'payment_tag' | (typeof TERMS_REQUIRED)[number]>): OfferStatus {
  const missing = missingTermsFields(project);
  return { missing, ...(missing.length === 0 ? { terms_url: termsUrl(project.slug) } : {}), payment_tag: project.payment_tag };
}
/** The one line for the founder after an `offer_set`. Pure. */
export const offerLine = (s: OfferStatus): string =>
  s.terms_url ? `The terms page is at ${s.terms_url}.` : `The terms page still needs: ${s.missing.join(', ')}.`;
