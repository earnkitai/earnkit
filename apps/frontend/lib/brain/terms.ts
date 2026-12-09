/**
 * Brain v1 C2: the terms page of a project (/t/<slug>). `termsPage` is pure: from a project row it builds the seven
 * legal items of the playbook's offer.md ("Legal minimum", "Legal starting text", "Refund policy text") with every
 * `[...]` filled from the row, or null when the project is killed, a needed field is missing, or the stored contact
 * is not an email address. `readTermsRow` is the one read behind the page and the proxy's gate; it is not scoped to
 * a founder, because the reader is a buyer. `liveSlugs` is the set the proxy keeps for 30 seconds, so a request for a
 * slug nobody has costs no read of its own.
 *
 * The page holds the legal items only: no pay button, no sales copy, and no link a founder supplied but the
 * seller's contact, an email address checked when it was reported (offer.ts) and again here, linked as a mailto
 * address built from its encoded parts.
 *
 * Where the page's words differ from the playbook's starting text (each is listed in playbook/TAGS.md):
 * - Delivery. The playbook says "You get [deliverable] by [date]. If we will miss that date, we tell you before it
 *   and offer a full refund." The page is read before any payment exists, so there is no date to print: it says
 *   "You get <promise> within N days of your payment. If we will miss that, we tell you before then and offer a
 *   full refund.", N being the project's delivery days; "of your first payment" when the price repeats. A promise
 *   of more than one sentence does not fit inside that sentence, so it stands on its own: "You get: <promise>
 *   Delivered within N days of your payment. If we will miss that, ...".
 * - Price. The playbook's "$[price]" is the amount in the project's own currency.
 * - Privacy. The playbook says each message "was written from a template you approved". On a page a buyer reads,
 *   "you" is the buyer, who approved nothing: the page says "a template we approved".
 * - Refund, only when the price repeats (period month or year): "within 30 days of your most recent payment" and
 *   "the full amount of that payment". For a single payment the playbook's text is unchanged.
 */
import { sql, type Db } from '../v5/db';
import { mailto, missingTermsFields, readContact, type Period } from './offer';
import { normalSlug, type Project } from './projects';
import type { Stage } from './playbook';

/** What the page reads of a project. Never the Stripe key names, the idea or the payment link. */
export type TermsRow = {
  slug: string;
  stage: Stage;
  product_name: string | null;
  promise: string | null;
  price_cents: number | null;
  currency: string | null;
  period: Period;
  delivery_days: number | null;
  seller_legal_name: string | null;
  seller_country: string | null;
  seller_contact: string | null;
  governing_law: string | null;
  offer_set_at: Date | null;
  created_at: Date;
};
const TERMS_COLUMNS = [
  'slug', 'stage', 'product_name', 'promise', 'price_cents', 'currency', 'period', 'delivery_days',
  'seller_legal_name', 'seller_country', 'seller_contact', 'governing_law', 'offer_set_at', 'created_at',
] as const satisfies readonly (keyof TermsRow & keyof Project)[];

export type TermsItem = {
  title: string;
  lines: string[];
  /** Item 1 only: the contact is shown after the lines, as the page's one link. */
  contact?: true;
};
export type TermsPage = {
  slug: string;
  product_name: string;
  /** "Pre-sale: charge before building, deliver in N days". */
  label: string;
  /** "Sold by <seller legal name>, not by EarnKit." */
  sold_by: string;
  /** "Terms last set on 9 December 2026." */
  dated: string;
  /** The seller's contact, an email address: the words shown and the mailto address the link goes to. */
  contact: { text: string; href: string };
  /** The seven legal items, in the playbook's order. */
  items: TermsItem[];
};

/** The playbook's refund policy text, unchanged (offer.md, "Refund policy text"). */
export const REFUND_TEXT =
  "Try it for 30 days. If it is not right for you, reply 'refund' within 30 days of your payment and we will return the full amount to the card you paid with. No form, no questions asked.";
/** The same policy for a price that repeats: the refund covers the most recent payment. */
export const REFUND_TEXT_REPEATING =
  "Try it for 30 days. If it is not right for you, reply 'refund' within 30 days of your most recent payment and we will return the full amount of that payment to the card you paid with. No form, no questions asked.";
/** The refund policy for a period. Pure. */
export const refundText = (period: Period): string => (period === 'month' || period === 'year' ? REFUND_TEXT_REPEATING : REFUND_TEXT);
/** The one line under the page, in place of the site's footer. */
export const HOSTED_LINE = 'This page is hosted by EarnKit for the seller. EarnKit is not the seller and does not take the payment.';
export const ITEM_TITLES = ['Seller', 'What is sold', 'Price', 'Delivery', 'Terms', 'Privacy', 'Refund policy'] as const;
const PERIOD_WORDS: Readonly<Record<Period, string>> = { once: 'once', month: 'each month', year: 'each year' };

/** Text as the end of a sentence: with a full stop unless it already ends one. Pure. */
const sentence = (s: string): string => (/[.!?]$/.test(s) ? s : `${s}.`);
/** Text on one line. Pure. */
const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, ' ').trim();
/** Text for the middle of a sentence: on one line, with no sentence end of its own. Pure. */
const inline = (s: string): string => oneLine(s).replace(/[.!?\s]+$/, '');
/** Text that ends a sentence: on one line, keeping its own "!" or "?" and never getting a second full stop. Pure. */
const closing = (s: string): string => sentence(oneLine(s).replace(/\.+$/, ''));
const days = (n: number): string => (n === 1 ? '1 day' : `${n} days`);
/** Whether a text is more than one sentence: a full stop, "!" or "?" with more text after it. Pure. */
const manySentences = (s: string): boolean => /[.!?]\s/.test(inline(s));
/**
 * The delivery line. A one-sentence promise sits inside it ("You get <promise> within N days of your payment."); a
 * promise of several sentences stands on its own first ("You get: <promise> Delivered within N days of your
 * payment."). Pure.
 */
export function deliveryLine(promise: string, n: number, repeats: boolean): string {
  const when = `within ${days(n)} of your ${repeats ? 'first payment' : 'payment'}.`;
  const got = manySentences(promise) ? `You get: ${closing(promise)} Delivered ${when}` : `You get ${inline(promise)} ${when}`;
  return `${got} If we will miss that, we tell you before then and offer a full refund.`;
}

/**
 * A price as a buyer reads it: the amount in the currency's own form, then how often it is charged ("$49.00, once",
 * "€49.00, each month"). `cents` is in the currency's smallest unit, as Stripe counts it, so a currency with no
 * minor unit (jpy) is not divided. Pure.
 */
export function priceText(cents: number, currency: string, period: Period): string {
  const code = currency.toUpperCase();
  let amount: string;
  try {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: code });
    amount = format.format(cents / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
  } catch {
    amount = `${(cents / 100).toFixed(2)} ${code}`;
  }
  return `${amount}, ${PERIOD_WORDS[period] ?? PERIOD_WORDS.once}`;
}

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** A day as the page prints it, in UTC: "9 December 2026". Pure. */
export const dateText = (d: Date): string => DATE.format(d);

/** Every word of a page, one string: what the placeholder check and the tests read. Pure. */
export function termsText(page: TermsPage): string {
  return [page.product_name, page.label, page.sold_by, page.dated, page.contact.text, ...page.items.flatMap((i) => [i.title, ...i.lines])].join('\n');
}

/**
 * The page of a project, or null: a killed project, or one with a needed field missing (offer.ts TERMS_REQUIRED).
 * Throws when a `[` or `]` is left in the text, so a placeholder can never reach a buyer: the route answers that
 * with its 404. Pure.
 */
export function termsPage(row: TermsRow): TermsPage | null {
  if (row.stage === 'killed' || missingTermsFields(row).length > 0) return null;
  // The contact becomes the page's one link: a stored value that is not an email address (a row written some other
  // way than offer_set) is read as missing, so nothing but a mailto address can reach an href.
  const checked = readContact(row.seller_contact);
  if (!checked.ok) return null;
  const product = row.product_name!;
  const promise = row.promise!;
  const seller = row.seller_legal_name!;
  const country = row.seller_country!;
  const contact = checked.value;
  const n = row.delivery_days!;
  const price = priceText(row.price_cents!, row.currency!, row.period);
  const repeats = row.period === 'month' || row.period === 'year';
  const date = dateText(row.offer_set_at ?? row.created_at);
  const page: TermsPage = {
    slug: row.slug,
    product_name: product,
    label: `Pre-sale: charge before building, deliver in ${days(n)}`,
    sold_by: `Sold by ${seller}, not by EarnKit.`,
    dated: `Terms last set on ${date}.`,
    contact: { text: contact, href: mailto(contact) },
    items: [
      { title: ITEM_TITLES[0], lines: [sentence(`${seller}, ${country}`)], contact: true },
      { title: ITEM_TITLES[1], lines: [sentence(product), ...promise.split('\n').map((l) => l.trim()).filter((l) => l !== '')] },
      { title: ITEM_TITLES[2], lines: [`${price}, charged through Stripe.`] },
      // Days from payment, not a date: the page is shown before a payment exists (see the note at the top).
      { title: ITEM_TITLES[3], lines: [deliveryLine(promise, n, repeats)] },
      {
        title: ITEM_TITLES[4],
        lines: [
          `${inline(product)} is sold by ${seller}, ${inline(country)}. Contact: ${contact}.`,
          `By paying you agree to these terms. You get: ${closing(promise)} Price: ${price}, charged through Stripe.`,
          'It is for your own use; do not resell or misuse it. It is provided as is. As far as the law allows, our liability is limited to the amount you paid.',
          `The law of ${inline(row.governing_law!)} applies. Dated ${date}.`,
        ],
      },
      {
        title: ITEM_TITLES[5],
        lines: [
          `To deliver ${inline(product)} we keep your name, your contact and what you send us. Stripe handles your card; we never see the full number.`,
          'We use hosting and AI tools to run the service; every message we send you was written from a template we approved. We do not sell your data.',
          `Write to ${contact} to see or delete it; we answer within 30 days.`,
        ],
      },
      { title: ITEM_TITLES[6], lines: [refundText(row.period)] },
    ],
  };
  if (/[[\]]/.test(termsText(page))) throw new Error('terms page: a placeholder is left in the text');
  return page;
}

/** `termsPage`, with a page that would throw read as no page. Pure. */
export function termsPageOrNull(row: TermsRow | null): TermsPage | null {
  if (!row) return null;
  try {
    return termsPage(row);
  } catch {
    return null;
  }
}

/**
 * The project behind a terms page, by its slug as the address has it, or null: text that could be no slug (no
 * query is made), a slug in another letter case than the stored one, or no such project. A failed read throws.
 */
export async function readTermsRow(slug: string, db: Db = sql()): Promise<TermsRow | null> {
  if (normalSlug(slug) !== slug) return null;
  const rows = await db<TermsRow[]>`SELECT ${db([...TERMS_COLUMNS])} FROM brain_projects WHERE slug = ${slug}`;
  return rows[0] ?? null;
}

/**
 * The slugs of every project that is not killed: what the proxy keeps for 30 seconds, so a request for any other
 * slug is a 404 with no read of its own. A failed read throws.
 */
export async function liveSlugs(db: Db = sql()): Promise<ReadonlySet<string>> {
  const rows = await db<{ slug: string }[]>`SELECT slug FROM brain_projects WHERE stage <> 'killed'`;
  return new Set(rows.map((r) => r.slug));
}

/** The page at a slug, or null (a 404). A failed read throws: the caller shows the unavailable page, never a 404. */
export async function termsPageBySlug(slug: string, db: Db = sql()): Promise<TermsPage | null> {
  return termsPageOrNull(await readTermsRow(slug, db));
}

/** What the unavailable page says when the read behind a terms page failed. */
export const TERMS_UNAVAILABLE = 'This page is unavailable right now. Try again in a few minutes.';
