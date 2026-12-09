/**
 * Brain v1 C1: the offer and seller fields a role reports with an `offer_set` event, and what the terms page still
 * needs. Pure: `readOffer` checks a payload and returns the fields as they are stored; report.ts writes them to the
 * project row under its lock.
 *
 * Every field is optional in one event, so an offer can be reported in parts. A key outside the list is refused by
 * name. Text is plain text: no control characters, no angle or square brackets, one line except `promise`, and no
 * web address in any text field, because the terms page (/t/<slug>) shows these words to a buyer and must carry no
 * founder-supplied link but the checked contact. The payment link is a Stripe address or nothing. The two Stripe
 * key-name columns are not fields here: no tool caller can write them.
 *
 * Two rules need the project and are checked in guards.ts: a project in stage `killed` takes no offer, and
 * `sensitive_data`, once true, goes back to false only after a `privacy_review_logged` event, so the privacy review
 * before `build` cannot be stepped round by clearing the mark.
 */
import { normalizeCurrency, type Project } from './projects';

export const PERIODS = ['once', 'month', 'year'] as const;
export type Period = (typeof PERIODS)[number];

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

export const PRICE_MIN_CENTS = 50;
export const PRICE_MAX_CENTS = 10_000_000;
export const DELIVERY_DAYS_MAX = 60;
export const URL_MAX = 500;
export const CONTACT_MAX = 200;
/** The longest each text field may be. */
export const TEXT_MAX = { product_name: 80, promise: 500, seller_legal_name: 120, seller_country: 60, governing_law: 80 } as const;
type TextField = keyof typeof TEXT_MAX;
const TEXT_FIELDS = Object.keys(TEXT_MAX) as TextField[];

/** The gates whose trusted `founder_yes` allows an offer: the first-offer card, by its own name or as the move it opens. */
export const OFFER_GATES: readonly string[] = ['first_offer', 'intake>validate'];
export const NO_OFFER_YES = `no founder_yes for the first-offer card: report founder_yes with gate "${OFFER_GATES[0]}" and the founder's words, then report offer_set again`;
export const KILLED_OFFER = 'this project is stopped and takes no offer: move it to validate first (founder_yes with gate "killed>validate", then stage_change)';
export const SENSITIVE_STAYS = 'sensitive_data can be set back to false only after a privacy_review_logged event: report the privacy review first';
export const EMPTY_OFFER = `offer_set needs at least one field in payload: ${OFFER_FIELDS.join(', ')}`;

/** Where a project's terms page is. v1 serves the path only; a host per project is deferred. */
export const termsUrl = (slug: string): string => `https://earnkit.com/t/${slug}`;

/**
 * C0 and C1 control characters and DEL, the Unicode line and paragraph separators, and the marks that reorder text
 * (a seller name must read on the page the way it was written). Tab and newline are in it: `promise` has its
 * newlines taken out before the check.
 */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const BRACKET = /[<>[\]]/;
/** A web address, or the start of one. */
const LINK = /https?:\/\/|www\./i;

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };
const bad = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** One text field as stored (trimmed; `promise` keeps its line breaks as \n), or why it is refused. Pure. */
function readText(field: TextField, v: unknown): Read<string> {
  const max = TEXT_MAX[field];
  const shape = `payload.${field} is plain text of 1 to ${max} characters`;
  if (typeof v !== 'string') return bad(shape);
  const multi = field === 'promise';
  const s = (multi ? v.replace(/\r\n?/g, '\n') : v).trim();
  if (s.length < 1 || s.length > max) return bad(shape);
  if (CONTROL.test(multi ? s.replace(/\n/g, '') : s)) return bad(`payload.${field} holds a control character${multi ? '' : ' or a line break'}: send plain text${multi ? '' : ' on one line'}`);
  if (BRACKET.test(s)) return bad(`payload.${field} holds < > [ or ]: send plain text without them`);
  if (LINK.test(s)) return bad(`payload.${field} holds a web address: the terms page carries no link but the seller's contact`);
  return { ok: true, value: s };
}

/** An https address with no user name, password or port and nothing a page could not show as plain text, or null. Pure. */
function httpsUrl(v: string, max: number): URL | null {
  if (v.length > max || CONTROL.test(v) || BRACKET.test(v) || /[\s"'`\\]/.test(v) || !/^https:\/\//i.test(v)) return null;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return null;
  }
  return url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === '' && url.hostname.includes('.') ? url : null;
}

const PAYMENT_LINK_SHAPE = 'payload.payment_link_url is a Stripe payment link: an https address on buy.stripe.com or another stripe.com host';
/** A Stripe payment link as stored, or why it is refused: https, and the host is buy.stripe.com or ends in .stripe.com. Pure. */
export function readPaymentLink(v: unknown): Read<string> {
  if (typeof v !== 'string') return bad(PAYMENT_LINK_SHAPE);
  const url = httpsUrl(v.trim(), URL_MAX);
  if (!url) return bad(PAYMENT_LINK_SHAPE);
  const host = url.hostname.toLowerCase();
  return host === 'buy.stripe.com' || host.endsWith('.stripe.com') ? { ok: true, value: url.href } : bad(PAYMENT_LINK_SHAPE);
}

const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
/** Whether a stored contact is an email address (else it is an https address). Pure. */
export const isEmail = (contact: string): boolean => EMAIL.test(contact);
const CONTACT_SHAPE = `payload.seller_contact is an email address or an https address, at most ${CONTACT_MAX} characters`;
/** The seller's contact as stored: an email address, or an https address. Pure. */
export function readContact(v: unknown): Read<string> {
  if (typeof v !== 'string') return bad(CONTACT_SHAPE);
  const s = v.trim();
  if (s.length < 1 || s.length > CONTACT_MAX) return bad(CONTACT_SHAPE);
  if (isEmail(s)) return { ok: true, value: s };
  const url = httpsUrl(s, CONTACT_MAX);
  return url ? { ok: true, value: url.href } : bad(CONTACT_SHAPE);
}

const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/**
 * The fields of an `offer_set` payload as they are stored, or the first reason it is refused. A key outside
 * OFFER_FIELDS is refused by name; so is a payload with no field. Pure.
 */
export function readOffer(payload: Record<string, unknown>): { ok: true; fields: OfferFields } | { ok: false; reason: string } {
  const unknown = Object.keys(payload).filter((k) => !(OFFER_FIELDS as readonly string[]).includes(k));
  if (unknown.length > 0) return bad(`offer_set does not take payload.${unknown.slice(0, 5).map((k) => k.slice(0, 40)).join(', payload.')}: the fields are ${OFFER_FIELDS.join(', ')}`);
  const sent = Object.entries(payload).filter(([, v]) => v !== undefined);
  if (sent.length === 0) return bad(EMPTY_OFFER);
  const p = Object.fromEntries(sent);
  const fields: OfferFields = {};
  for (const field of TEXT_FIELDS) {
    if (!(field in p)) continue;
    const read = readText(field, p[field]);
    if (!read.ok) return read;
    fields[field] = read.value;
  }
  if ('price_cents' in p) {
    if (!whole(p.price_cents, PRICE_MIN_CENTS, PRICE_MAX_CENTS)) return bad(`payload.price_cents is a whole number from ${PRICE_MIN_CENTS} to ${PRICE_MAX_CENTS}, in the currency's smallest unit (4900 is 49.00)`);
    fields.price_cents = p.price_cents;
  }
  if ('currency' in p) {
    const currency = typeof p.currency === 'string' ? normalizeCurrency(p.currency) : null;
    if (currency === null) return bad('payload.currency is three letters, like usd');
    fields.currency = currency;
  }
  if ('period' in p) {
    if (!(PERIODS as readonly unknown[]).includes(p.period)) return bad(`payload.period is one of ${PERIODS.join(', ')}`);
    fields.period = p.period as Period;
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
