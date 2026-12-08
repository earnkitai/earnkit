/**
 * v3.9.5 (#159): the draft check's number rule, as one table. Pure.
 *
 * Every number token in a draft answer passes for a rule that can be named, or is flagged with the reason. First hit
 * wins, per token (`classifyNumber`; the order as fixed by the v3.9.5 review, B2 and B3):
 *
 *  1. question_text  the number, with its unit, is in the field's own label or description
 *  2. team_count     a team-size field: the team's count, or a range holding it
 *  3. ask_in_range   an ask field: inside a range the program states and the builder's max_ask_usd
 *  4. traction context: a traction noun in the number's clause after it or in the words before it, a growth word, a
 *                    period comparison or a multiplier (users, teams, MRR, run-rate, 40% month-over-month, 10x, ...).
 *                    Such a number never passes 5 to 8, whatever the option, choice or identity words: it needs proof
 *                    or a record fact (9, 10), else `traction_unproven`. A team count is the team only with its team
 *                    phrase adjacent ("team of 4", "4 engineers on the team", "2 co-founders"). Review round 2: on a
 *                    generic check, and for a year-shaped number, counted things within two words after it ("2000
 *                    startups", "12 hospitals") are traction too, unless the whole answer is the form's own option
 *  5. option_text    the whole answer is one of the field's options (catalog, live form, or on a generic check for a key
 *                    with no form field, the agent's choice-shaped field_options), or the number is inside one of the
 *                    form's own options (not the agent's)
 *  6. choice_like    a field of no known type (no form field for the key), no options, a short choice-shaped answer
 *                    with no traction noun, the number a bare small integer ("Cohort 12"); never a catalog or live field
 *  7. identity_fact  an identity word adjacent to the number in its clause, or in the field's own label (never the
 *                    draft's key): ownership (a percent; "own" only of the builder's company or with nothing after),
 *                    funding (a money amount the builder raised: `raiseIsOurs`), visa and dates (a year, an age), team,
 *                    contact. Labelled builder_stated, never verified
 *  8. year           a plain year (1900 to 2100)
 *  9-11              (the caller) a proof item, a record fact (`recordFacts`), the program's own figure
 * 12. flagged        `unsupported_number` with `rule` (traction_unproven or no_context) and `reason`
 *
 * Not read at all (`dropCodes`): visa and immigration form codes from a fixed list (O-1, H-1B, I-140, ...) and phone
 * numbers (by shape, or with a phone word before them; never with a counted noun after them). The word lists are data:
 * a miss is a one-line change here. Backstop: a number no anchored rule names is flagged, never passed.
 *
 * Design: docs/design-docs-and-implementation-plans/v3.9.5-check-numbers-form-fields.md.
 */
import type { SubmissionRequirement } from '../v5/program-file';
import type { BuilderRecord } from './record';

export type AcceptedRule = 'option_text' | 'question_text' | 'team_count' | 'ask_in_range' | 'identity_fact' | 'year' | 'choice_like' | 'program_figure';
export type IdentityRule = 'ownership' | 'funding' | 'visa' | 'dates' | 'team' | 'contact_id';
export type TractionClaim = 'users' | 'revenue' | 'downloads' | 'growth' | 'stars' | 'other';
export type OptionSource = 'catalog' | 'live_form' | 'agent';
export type FlagRule = 'traction_unproven' | 'no_context';

/** A number a rule passed, as the check's `accepted` lists it. */
export type AcceptedNumber = { field: string; value: string; rule: AcceptedRule; detail?: string; source?: OptionSource };

export const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
/**
 * A number as written: optional $, digits with commas, decimals, a k/m/b or % suffix. v3.8 G-B N: it ends on a digit,
 * so "2021," reads 2021.
 */
export const NUM_RE = /\$?\b\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s?(?:k|m|b|K|M|B)\b|%)?/g;
/** A plain year as written: four digits, 1900 to 2100, no $ or suffix. */
export const isYear = (s: string) => /^(?:19\d\d|20\d\d|2100)$/.test(s);
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
/**
 * The day in a written date ("March 10", "10 March", "10th of March"): not a number to support. The comma after
 * "March 10," goes with it, so the year stays in the clause its words are in.
 */
const DAY_RE = new RegExp(String.raw`\b(${MONTH})\s+\d{1,2}(?:st|nd|rd|th)?\b,?|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTH})(?=\W|$)`, 'gi');
const dropDays = (text: string) => text.replace(DAY_RE, (_m, a?: string, b?: string) => ` ${a ?? b} `);
/**
 * v3.9.1: an ISO date ("2026-12-06") reads as its year only, so the year rule applies; a version tied to a name or a v
 * ("Apache-2.0", "v2.1", "1.4.2") is dropped.
 */
const ISO_DATE_RE = /\b((?:19|20)\d\d)-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:T[\d:.]+(?:Z|[+-]\d\d:?\d\d)?)?\b/g;
const VERSION_RE = /\b[A-Za-z][A-Za-z.+]*-\d\.\d+(?:\.\d+)*\b(?!\s?%)|\bv\d+(?:\.\d+)+\b(?!\s?%)|\b\d+\.\d+\.\d+\b(?!\s?%)/g;
export const dropDates = (text: string) => dropDays(text.replace(ISO_DATE_RE, ' $1 ').replace(VERSION_RE, ' '));
/** Dashes compared as one ("1–10" and "1-10"). */
export const dashes = (s: string) => s.replace(/[‐-―−]/g, '-');

/** Visa and immigration form codes, a fixed list (not a pattern, so "Q-3" or "top-5" is still read). */
const CODE_RE = /(?<![\w-])(?:O-1[AB]?|H-1B1?|H-4|L-1[AB]?|E-[23]|F-1|J-1|TN-1|EB-1A?|EB-[235]|I-140|I-485|I-797|I-20|I-94)(?![\w-])/gi;
/** A phone-number candidate: led by + or a bracketed area code, then digits in groups. */
const PHONE_RE = /(?<![\w$])(?:\+\d[\d\s().-]*\d|\(\d{2,4}\)[\s.-]?\d[\d\s.-]*\d)/g;
/**
 * v3.9.5 review B3: a phone number by its shape alone: + and a country code then at least two more separated groups
 * ("+1 555 123 4567"), or a US bracketed area code ("(415) 555-0100"). "+2500000 downloads" is not one.
 */
const PHONE_SHAPE = /^(?:\+\d{1,3}(?:[\s.-]+\(?\d{2,5}\)?){2,5}|\(\d{3}\)[\s.-]?\d{3}[\s.-]\d{4})$/;
/**
 * Words that make a + or bracketed digit run a phone number whatever its shape. Review round 2: a phone word only
 * ("mobile" is an app as often as a phone: "Our mobile app has +2500000 downloads").
 */
const PHONE_CONTEXT = /\b(?:tel|phone|call|whatsapp|contact)\b/i;
/**
 * The text with visa codes and phone numbers blanked (same length, so positions hold). A phone number needs its shape
 * or a phone word in the 40 characters before it, and is never one when a counted noun follows it ("+1 000 000
 * downloads"); any other digit run is still read. Pure.
 */
export function dropCodes(text: string): string {
  const blank = (m: string) => ' '.repeat(m.length);
  const t = dashes(text).replace(CODE_RE, blank);
  return t.replace(PHONE_RE, (m, at: number) => {
    if (m.replace(/\D/g, '').length < 7) return m;
    const next = wordsOf(t.slice(at + m.length).split(/[,;:.!?\n]/)[0])[0];
    if (next && countedNoun(next)) return m;
    return PHONE_SHAPE.test(m.trim()) || PHONE_CONTEXT.test(t.slice(Math.max(0, at - 40), at)) ? blank(m) : m;
  });
}

/** A written number's value: "$5k" 5000, "1,240" 1240, "12%" 12. NaN when it does not read. Pure. */
export function numberValue(s: string): number {
  const m = /^\$?([\d,]*\.?\d+)\s?([kmb%])?$/i.exec(s.trim());
  if (!m) return Number.NaN;
  const base = Number(m[1].replace(/,/g, ''));
  const mult = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? '').toLowerCase() as 'k' | 'm' | 'b'] ?? 1;
  return base * mult;
}

/** The numbers a text holds, by value. Pure. */
export const numbersIn = (text: string): number[] =>
  [...text.replace(URL_RE, ' ').matchAll(NUM_RE)].map((m) => numberValue(m[0])).filter((n) => Number.isFinite(n));

/** A token's unit as compared with the question's own figures: money, percent or plain. */
const unitOf = (token: string) => (token.trim().startsWith('$') ? '$' : token.trim().endsWith('%') ? '%' : '');

/**
 * Record keys that are EarnKit's own stamps, ids or the builder's settings, never a fact about their work: before v3.9.5
 * an ISO stamp like `2026-12-07T18:44:05Z` made 44 and 5 "record facts", and so did `policy.max_per_night` (5 by
 * default), so a draft's 44 and 5% passed by coincidence.
 */
const STAMP_KEYS = new Set(['meta', 'consents', 'policy', 'set_at', 'checked_at', 'read_at', 'evidence_read_at', 'approved_at', 'unapproved_at', 'withdrawn_at', 'at', 'id', 'repo_id', 'version', 'hash']);

/** The numbers the builder's record states as facts (stamps and ids skipped; an ISO date in a fact is its year). Pure. */
export function recordFacts(record: BuilderRecord): Set<number> {
  const out = new Set<number>();
  const walk = (v: unknown) => {
    if (typeof v === 'string') for (const n of numbersIn(dropDates(v))) out.add(n);
    else if (typeof v === 'number' && Number.isFinite(v)) out.add(v);
    else if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!STAMP_KEYS.has(k)) walk(x);
  };
  walk(record);
  return out;
}

// Rule 5: traction words. v3.9.5 review B3: a traction noun in the clause right after the number (up to the next
// number), or in the words before it in its sentence (across a year or a thousands group only), a growth word before it,
// a period comparison after it ("40% month-over-month", "72% year over year"), or a multiplier. Tested before every
// option, choice and identity rule: a false flag costs one fix, a false pass sends a bad claim.
const CLAIM_NOUNS: Record<string, TractionClaim> = {
  user: 'users', users: 'users', userbase: 'users', customer: 'users', customers: 'users', client: 'users', clients: 'users',
  subscriber: 'users', subscribers: 'users', signups: 'users', 'sign-ups': 'users', signup: 'users', members: 'users',
  wallets: 'users', followers: 'users', visitors: 'users', visits: 'users', views: 'users', pageviews: 'users', impressions: 'users',
  sessions: 'users', dau: 'users', wau: 'users', mau: 'users', waitlist: 'users', paying: 'users', accounts: 'users',
  teams: 'users', organizations: 'users', organisations: 'users', orgs: 'users', companies: 'users', businesses: 'users',
  merchants: 'users', creators: 'users', players: 'users', students: 'users', learners: 'users', actives: 'users',
  developers: 'users', devs: 'users', engineers: 'users', builders: 'users',
  revenue: 'revenue', revenues: 'revenue', mrr: 'revenue', arr: 'revenue', gmv: 'revenue', sales: 'revenue', tvl: 'revenue',
  volume: 'revenue', bookings: 'revenue', margin: 'revenue', margins: 'revenue', profit: 'revenue', income: 'revenue',
  'run-rate': 'revenue', runrate: 'revenue', prices: 'revenue', price: 'revenue', pricing: 'revenue',
  transactions: 'other', txs: 'other', requests: 'other', calls: 'other', queries: 'other', orders: 'other', market: 'other',
  installs: 'downloads', downloads: 'downloads',
  stars: 'stars', forks: 'stars',
  // Review round 2 (SF1): the traction nouns the generic check once passed as an option or a choice.
  maus: 'users', daus: 'users', waus: 'users', startups: 'users', smbs: 'users', smes: 'users', enterprises: 'users',
  logos: 'users', leads: 'users', 'opt-ins': 'users', optins: 'users', partners: 'users',
  contracts: 'revenue', pilots: 'revenue', deals: 'revenue', hits: 'other', mentions: 'other', nps: 'other',
  share: 'other', clones: 'stars',
  growth: 'growth', grew: 'growth', grown: 'growth', growing: 'growth', increase: 'growth', increased: 'growth', mom: 'growth', yoy: 'growth',
  wow: 'growth', qoq: 'growth', retention: 'growth', churn: 'growth', conversion: 'growth', 'month-over-month': 'growth',
  'year-over-year': 'growth', 'week-over-week': 'growth', 'quarter-over-quarter': 'growth',
};
/** A period word after the number: a rate, read as users when no noun names it ("1,200 people opt in weekly"). */
const PERIOD_WORDS = new Set(['daily', 'weekly', 'monthly', 'yearly', 'annually', 'annual', 'per']);
/** A growth word before the number ("grew 23%", "up 40%"). */
const GROWTH_BEFORE = new Set(['grew', 'grown', 'growing', 'increased', 'increase', 'up', 'doubled', 'tripled']);
/** "72% year over year", "40% month on month". */
const OVER_PERIOD = /^\s*(?:year|month|week|quarter)[\s-]+(?:over|on)[\s-]+(?:year|month|week|quarter)\b/i;
const NUMERIC_WORD = /^[$+]?\d/;

/** A text's words, lower case, punctuation trimmed (a word keeps inner dashes and apostrophes). */
const wordsOf = (s: string): string[] => s.toLowerCase().split(/\s+/).map((w) => w.replace(/^[^a-z0-9$]+|[^a-z0-9%]+$/g, '')).filter(Boolean);
/** A sentence boundary: . ! ? ; or a line break, then a space or the end. */
const SENTENCE_STOP = /[.!?;](?=\s|$)|\n/g;
const sentenceStart = (s: string, at: number): number => {
  let cut = -1;
  for (const m of s.slice(0, at).matchAll(SENTENCE_STOP)) cut = m.index;
  return cut + 1;
};
const sentenceEnd = (s: string, at: number): number => {
  const m = /[.!?;](?=\s|$)|\n/.exec(s.slice(at));
  return m ? at + m.index : s.length;
};
/** A clause: the sentence cut at a comma or a semicolon. */
const clauseStart = (s: string, at: number): number => Math.max(sentenceStart(s, at), s.lastIndexOf(',', at - 1) + 1);
const clauseEnd = (s: string, at: number): number => {
  const end = sentenceEnd(s, at);
  const comma = s.indexOf(',', at);
  return comma >= 0 && comma < end ? comma : end;
};

/**
 * Review round 2: words ending in s that count no things: spans (a date or a duration), money, equity, funders, and
 * function words. Anything else in plural shape after a number is counted things ("2000 startups", "5,000 SMBs").
 */
const NOT_COUNTED = new Set([
  'seconds', 'secs', 'minutes', 'mins', 'hours', 'hrs', 'days', 'weeks', 'months', 'mos', 'years', 'yrs', 'decades', 'times',
  'dollars', 'euros', 'pounds', 'rupees', 'usd', 'shares', 'options', 'angels', 'investors', 'vcs', 'backers',
  'was', 'has', 'does', 'goes', 'this', 'its', 'his', 'hers', 'ours', 'yours', 'theirs', 'yes', 'thus', 'always', 'perhaps',
  'besides', 'towards', 'afterwards', 'sometimes', 'news', 'series', 'whereas', 'lens', 'canvas', 'alias', 'atlas',
]);
/** A word that counts things: a traction noun, NPS, or a plural not on the list above. Pure. */
export const countedNoun = (w: string): boolean =>
  !!CLAIM_NOUNS[w] || (/^[a-z][a-z'’-]*[a-z]s$/.test(w) && !/(?:ss|us|is)$/.test(w) && !NOT_COUNTED.has(w));

/**
 * The words after a number in its clause, up to `n`, stopping at the next number (its own noun is its own). A number
 * written in space-separated thousands groups ("1 000 000 downloads") reads its groups as itself.
 */
function wordsAfter(s: string, start: number, end: number, n: number): string[] {
  const tail = s.slice(end, sentenceEnd(s, end)).split(/[,;:]/)[0];
  const grouped = /^\d{1,3}$/.test(s.slice(start, end).trim());
  const out: string[] = [];
  for (const w of wordsOf(tail)) {
    if (grouped && out.length === 0 && /^\d{3}$/.test(w)) continue;
    if (NUMERIC_WORD.test(w) || out.length === n) break;
    out.push(w);
  }
  return out;
}

/** People nouns a team is counted in. */
const TEAM_PEOPLE = /^(?:full-time\s+|part-time\s+)?(?:people|persons|founders|engineers|developers|devs|builders|members|employees|staff|ftes)\b/;
/**
 * Review round 2: a team count only with its team phrase adjacent to the number: "team of 4 (engineers)", "team
 * size: 4", "4 engineers on the team", "2 co-founders", "a 3-person team", "we are 3 people", "we have 12 employees".
 * A "we are", "our team" or "team" elsewhere in the sentence never makes "5,000 engineers" a team. Pure.
 */
export function teamAdjacent(s: string, start: number, end: number): boolean {
  const before = s.slice(sentenceStart(s, start), start).toLowerCase();
  const tail = s.slice(end, clauseEnd(s, end)).toLowerCase().replace(/^\s+/, '');
  if (/^-?\s*(?:co-?founders?|cofounders?)\b/.test(tail) || /^-\s*person\s+team\b/.test(tail)) return true;
  const next = wordsOf(tail)[0];
  if (/\b(?:team of|team size(?: is| of)?|team members|headcount(?: is| of)?)\s*:?\s*$/.test(before))
    return !next || !CLAIM_NOUNS[next] || TEAM_PEOPLE.test(tail);
  if (!TEAM_PEOPLE.test(tail)) return false;
  if (/^(?:\S+\s+){1,3}?(?:on|in) (?:the|our|my) team\b/.test(tail)) return true;
  if (/\b(?:we are|we're|we’re)\s*$/.test(before)) return true;
  return /\b(?:we have|we employ|we've got|we’ve got)\s*$/.test(before) && /^(?:full-time\s+|part-time\s+)?(?:employees|staff|ftes)\b/.test(tail);
}

/** The traction claim a number at [start, end) of `s` is bound to, or null. Pure. */
export function tractionContext(s: string, start: number, end: number): TractionClaim | null {
  const tail = s.slice(end, sentenceEnd(s, end));
  if (/^x\b/i.test(tail)) return 'growth';
  if (OVER_PERIOD.test(tail)) return 'growth';
  // A team count with its team phrase adjacent is the team, never users.
  if (teamAdjacent(s, start, end)) return null;
  const noun = (w: string): TractionClaim | null => CLAIM_NOUNS[w] ?? null;
  // After: the clause, up to five words, stopping at the next number.
  const after = wordsAfter(s, start, end, 5);
  for (const w of after) {
    const c = noun(w);
    if (c) return c;
  }
  if (after.slice(0, 4).some((w) => PERIOD_WORDS.has(w))) return 'users';
  // Before: four words of the sentence, across a year ("Revenue (2024) 150") or the group before a thousands group
  // ("150 000") only.
  const words = wordsOf(s.slice(sentenceStart(s, start), start));
  const thousands = /^\d{3}$/.test(s.slice(start, end).trim()) && /\d $/.test(s.slice(Math.max(0, start - 2), start));
  const before: string[] = [];
  for (let k = words.length - 1; k >= 0 && before.length < 4; k--) {
    const w = words[k];
    if (NUMERIC_WORD.test(w)) {
      if (isYear(w) || (thousands && k === words.length - 1)) continue;
      break;
    }
    before.unshift(w);
  }
  const last = before.at(-1);
  if (last && GROWTH_BEFORE.has(last)) return 'growth';
  for (let i = before.length - 1; i >= 0; i--) {
    const c = noun(before[i]);
    if (c) return c;
  }
  if (before.slice(-3).some((w) => GROWTH_BEFORE.has(w) && w !== 'up')) return 'growth';
  return null;
}

/**
 * Review round 2 (SF1): counted things within two words after the number ("2000 startups", "5,000 SMBs", "40 NPS"), the
 * team's own count aside: the claim its noun names, else `other`. Read on a generic check and for a year. Pure.
 */
export function countedAfter(s: string, start: number, end: number): TractionClaim | null {
  if (teamAdjacent(s, start, end)) return null;
  const w = wordsAfter(s, start, end, 2).find(countedNoun);
  return w ? (CLAIM_NOUNS[w] ?? 'other') : null;
}

// Rule 7: identity words. v3.9.5 review B3: each must be adjacent to the number (four words before it, three after,
// inside its clause), and each sub-rule takes only the number shapes it can name: ownership a percent or a share count,
// funding a money amount the builder raised, visa and dates a year (or an age), team and contact a plain count or id.
// The field's own label (catalog or live form) is read too; the draft's key never is (the agent names it).
// Review round 2: a word that names identity in one object and traction in another ("closed", "share", "hold",
// "address", "opt", "mobile") counts only with the object that confirms it.
/** "own" is ownership only of the builder's own company or its equity, or with nothing after it. */
const OWN_VERB = /\b(?:own|owns|owned)$/;
/** "hold" is ownership only of the company or its equity, or with nothing after it and a holder as its subject. */
const HOLD_VERB = /\b(?:holds?|held|holding)$/;
const HOLDER_HOLDS = /\b(?:co-?founders?|cofounders?|founders?|ceo|cto|i|investors?|angels?|esop|pool)\s+(?:also\s+|still\s+)?(?:holds?|held|holding)$/;
const HELD_BY = /^\s*(?:is\s+)?held\s+by\s+(?:my\s+|our\s+|the\s+|a\s+)?(?:co-?founders?|cofounders?|founders?|ceo|cto|investors?|angels?|employees|esop|option pool|me)\b/i;
const OWN_OBJECT = /^(?:of\s+)?(?:the\s+|our\s+|my\s+|this\s+)?(?:company|startup|business|equity|stake|shares?|inc|llc|ltd|corp|gmbh)\b/;
const COMPANY_SUFFIX = /^of\s+(?:\S+\s+){1,3}?(?:inc|llc|ltd|corp|gmbh|labs)\b/;
const OWNERSHIP_ADJACENT = /\b(?:equity|cap ?table|stake|stakes|vested|vesting|stockholders?|shareholders?|option pool|esop|founder split|equity split|dilution|fully diluted)\b/;
/** A sentence that is an ownership list ("cap table: me 72%, co-founder 23%, ESOP 5%"): its percents are ownership. */
const OWNERSHIP_LIST = /\b(?:cap ?table|equity (?:split|breakdown)|ownership|shareholding|fully diluted)\b/i;
const RAISED_OBJECT = /\b(?:raised|raise|raising|invested)(?:\s+(?:a|an|about|around|over|nearly|roughly|just|another))?$/;
const FUNDING_ADJACENT = /\b(?:valuation|valued at|post-money|pre-money|convertible|pre-seed|seed|series [a-e]|angels?|investors?|investment|funding|round|grant of|raised)\b|(?<!market )\bcap\b/;
const VISA = /\b(?:visas?|valid until|valid through|valid to|expires|expiry|expiration|green card|permanent resident|citizenship|citizen|passport|work authorization|work permit|immigration)\b/;
const DATES = /\b(?:incorporated|founded|established|registered|formed|started|launched|since|born|graduated|class of|as of|until)\b/;
const AGE_BEFORE = /\b(?:i'm|i’m|i am|age|aged|age is)$/;
/** Contact words next to the number: a street-address or id shape ("500 Howard St", "zip code 94107", "EIN"). */
const CONTACT = /\b(?:phone|tel|whatsapp|street|st|ave|avenue|road|rd|blvd|suite|apt|apartment|floor|zip(?: code)?|postal|postcode|ein|tax id|vat|company number|registration number|duns|id number)\b/;
/**
 * The old window list, read on the field's own label only. Review round 2 (SF2): each takes only the shape it names:
 * dates and visa a year (a month-year reads as its year), an age label an age; "to date" or "since" in a label never
 * makes a plain count a date.
 */
const LABEL_IDENTITY: [IdentityRule, RegExp][] = [
  ['ownership', /\b(?:ownership|equity|cap ?table|shares?|stake|option pool|esop|founder split|equity split|dilution)\b/],
  ['funding', /\b(?:raised|raise|valuation|pre-seed|seed|series [a-e]|investment|investors?|funding|round)\b/],
  ['visa', /\b(?:visas?|valid until|expir\w*|green card|citizenship|passport|work authorization|work permit|immigration|opt)\b/],
  ['dates', /\b(?:incorporated|founded|established|founding|date|year|age|born|graduat\w*)\b/],
  ['team', /\b(?:team size|headcount|co-?founders?|founders|employees|full-time|part-time)\b/],
  ['contact_id', /\b(?:phone|tel|mobile|whatsapp|address|street|zip(?: code)?|postal|postcode|ein|tax id|vat|company number|registration number|duns|id number)\b/],
];
const AGE_LABEL = /\b(?:age|how old)\b/;
/** A span right after the number ("6 years", "3 months of runway"): a date or duration, never a figure to prove. */
const SPAN_AFTER = /^\s*(?:\+\s*)?(?:years?|yrs?|months?|weeks?|days?)\b/i;
const RAISE_VERB = /\b(?:raised|raise|raising|invested)\b/g;
const AUX = new Set(['have', 'has', 'had', 'already', 'so', 'far', 'to', 'date', 'in', 'total', 'together', 'also', 'just', 'recently', 'successfully', 'previously', 'and']);
const OUR_WORDS = new Set(['we', 'i', "we've", "i've", 'we’ve', 'i’ve', 'company', 'startup', 'team', 'founders', 'founder']);
/** Letters and digits only, lower case. */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Whether every raise verb in `sentence` is the builder's own: its subject is we, I, the company, or the record's
 * company or project name, or there is none ("$150K raised on a SAFE"). "Our customers raised $150K" is not. Pure.
 */
export function raiseIsOurs(sentence: string, ours: readonly string[]): boolean {
  for (const m of sentence.toLowerCase().matchAll(RAISE_VERB)) {
    const head = wordsOf(sentence.slice(0, m.index)).filter((w) => !AUX.has(w));
    const subject = head.at(-1);
    if (!subject || !/^[a-z'’]+$/.test(subject)) continue;
    const two = squash(head.slice(-2).join(''));
    if (!OUR_WORDS.has(subject) && !ours.includes(squash(subject)) && !ours.includes(two)) return false;
  }
  return true;
}

/** A number's shape as the identity sub-rules read it. */
const shapeOf = (token: string, tail: string) => {
  const t = token.trim();
  const pct = t.endsWith('%');
  const money = !pct && (t.startsWith('$') || /[kmb]$/i.test(t) || /^\s*(?:usd|dollars|eur|euros|gbp)\b/i.test(tail));
  return { pct, money, year: isYear(t), count: !pct && !money && /^\d[\d,]*$/.test(t) };
};

/**
 * The identity sub-rule a number `token` at [start, end) of `s` reads as: an identity word adjacent to it in its clause,
 * an ownership list sentence for a percent, else the field's own label. Pure.
 */
export function identityContext(s: string, start: number, end: number, field: { label?: string }, ours: readonly string[], token = s.slice(start, end)): IdentityRule | null {
  const from = clauseStart(s, start);
  const to = clauseEnd(s, end);
  const tail = s.slice(end, to);
  const sentence = s.slice(sentenceStart(s, start), sentenceEnd(s, end));
  const shape = shapeOf(token, tail);
  if (SPAN_AFTER.test(tail) && !shape.money && !shape.pct) return 'dates';
  if (shape.count && teamAdjacent(s, start, end)) return 'team';
  const before = wordsOf(s.slice(from, start)).slice(-4).join(' ');
  const after = wordsOf(tail).slice(0, 3).join(' ');
  const near = (re: RegExp) => re.test(before) || re.test(after);
  // A raise is the builder's only with the builder as its subject; a SAFE or a valuation alone needs none.
  const ourRaise = raiseIsOurs(sentence, ours);
  if (shape.pct || shape.count) {
    if (OWN_VERB.test(before)) {
      const object = wordsOf(tail).join(' ');
      const named = /^of\s+(?:the\s+|our\s+)?(\S+)/.exec(object)?.[1];
      if (shape.pct && (!object || OWN_OBJECT.test(object) || COMPANY_SUFFIX.test(object) || (named && ours.includes(squash(named))))) return 'ownership';
    } else if (HOLD_VERB.test(before)) {
      const object = wordsOf(tail).join(' ').split(/\b(?:and|but|while|whereas)\b/)[0].trim();
      if (OWN_OBJECT.test(object) || COMPANY_SUFFIX.test(object) || (!object && HOLDER_HOLDS.test(before))) return 'ownership';
    } else if (near(OWNERSHIP_ADJACENT) || HELD_BY.test(tail) || (shape.count && /^\s*shares\b/i.test(tail)) || (shape.pct && OWNERSHIP_LIST.test(sentence))) return 'ownership';
  }
  if (shape.money && ourRaise && (RAISED_OBJECT.test(before) || near(FUNDING_ADJACENT) || /\bSAFEs?\b/.test(s.slice(from, to)))) return 'funding';
  if ((shape.year || shape.count) && near(VISA)) return 'visa';
  if (shape.year && near(DATES)) return 'dates';
  if (shape.count && Number(token.replace(/,/g, '')) <= 120 && AGE_BEFORE.test(before)) return 'dates';
  if (shape.count && near(CONTACT)) return 'contact_id';
  const label = (field.label ?? '').toLowerCase();
  if (label)
    for (const [rule, re] of LABEL_IDENTITY) {
      if (!re.test(label)) continue;
      const fits =
        rule === 'funding' ? shape.money && ourRaise
        : rule === 'ownership' ? shape.pct || shape.count
        : rule === 'dates' ? shape.year || (AGE_LABEL.test(label) && shape.count && Number(token.replace(/,/g, '')) <= 120)
        : rule === 'visa' ? shape.year
        : shape.count;
      if (fits) return rule;
    }
  return null;
}

/** An answer folded for an option compare: case, spaces, dashes and trailing punctuation or quotes. Pure. */
export const foldOption = (s: string): string =>
  dashes(s).toLowerCase().replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ').trim().replace(/^["'“”‘’]+|["'“”‘’.!?,;:]+$/g, '').trim();

/**
 * The option the whole answer is (folded), or for a multi-choice answer (split on `,` `;` or a line break) the options
 * each part is; null when any part is not an option. A sentence that merely holds an option is no match. Pure.
 */
export function optionMatch(answer: string, options: readonly string[]): string[] | null {
  if (options.length === 0 || !answer.trim()) return null;
  const folded = new Map(options.map((o) => [foldOption(o), o]));
  const whole = folded.get(foldOption(answer));
  if (whole) return [whole];
  const parts = answer.split(/[,;\n]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const hits = parts.map((p) => folded.get(foldOption(p)));
  return hits.every((h): h is string => h !== undefined) ? hits : null;
}

const FIRST_PERSON = /\b(?:we|we're|we’re|we've|we’ve|our|us|i|i'm|i’m|i've|i’ve|my|me)\b/i;
/**
 * Rule 6: a short choice-shaped answer (at most 60 characters and 8 words, no sentence stop before its end, no first
 * person, at least one word of letters, no traction noun). Pure.
 */
export function choiceLike(answer: string): boolean {
  const a = answer.trim();
  if (a.length === 0 || a.length > 60 || a.split(/\s+/).length > 8) return false;
  if (/[.!?;]/.test(a.replace(/[.!?]+$/, ''))) return false;
  if (wordsOf(a).some((w) => CLAIM_NOUNS[w] || PERIOD_WORDS.has(w)) || OVER_PERIOD.test(a)) return false;
  // Review round 2 (SF1): "N <counted things>" is never a choice ("12 pilots", "40 logos").
  if ([...a.matchAll(NUM_RE)].some((m) => countedAfter(a, m.index, m.index + m[0].length))) return false;
  return !FIRST_PERSON.test(a) && /\p{L}{2,}/u.test(a);
}

/** A bare small integer: no $, %, k/m/b, decimals or commas, at most 3 digits. */
const BARE_SMALL = /^\d{1,3}$/;

/** What one field brings to the rule: its form entry (catalog or live), its options and where they came from. */
export type FieldRule = {
  key: string;
  /** The whole answer as given. */
  answer: string;
  r?: SubmissionRequirement;
  options?: { list: readonly string[]; source: OptionSource };
  /** The options the whole answer is (`optionMatch`), when it is. */
  whole?: string[] | null;
  /** The numbers the form's own options hold (catalog or live, never the agent's). */
  optionNumbers: Set<number>;
  /** The question's own figures, by value and unit. */
  questionNumbers: { v: number; unit: string }[];
  teamNumbers: Set<number>;
  askRanges: [number, number][];
  askCap: number;
  /** A generic check (a private or pending program): counted things after a number are traction (review round 2). */
  generic?: boolean;
};

/**
 * Builds a field's rule inputs. `agentOptions`: the agent's options for this key, read only on a generic check for a key
 * the program has no field for (v3.9.5 review B2: never over a catalog or live-form field), and only the choice-shaped
 * ones (`choiceLike`: short, no sentence, no first person, no traction noun). Pure.
 */
export function fieldRule(key: string, answer: string, r: SubmissionRequirement | undefined, o: { source: 'catalog' | 'live_form'; generic?: boolean; agentOptions?: readonly string[]; teamCount: number; askRanges: [number, number][]; askCap: number }): FieldRule {
  const own = r?.options && r.options.length > 0 ? r.options : null;
  const agent = !r && o.generic ? (o.agentOptions ?? []).filter(choiceLike) : [];
  const options = own ? { list: own, source: o.source } : agent.length > 0 ? { list: agent, source: 'agent' as const } : undefined;
  const optionNumbers = new Set((own ?? []).flatMap((x) => numbersIn(dashes(x))));
  const question = [r?.label, r?.description].filter((x): x is string => !!x).join(' ');
  const questionNumbers = [...dropDates(question.replace(URL_RE, ' ')).matchAll(NUM_RE)].map((m) => ({ v: numberValue(m[0]), unit: unitOf(m[0]) })).filter((x) => Number.isFinite(x.v));
  const teamNumbers = new Set<number>();
  if (r?.kind === 'team_size') {
    teamNumbers.add(o.teamCount);
    for (const m of dashes(answer).matchAll(/\b(\d+)\s*(?:-|to)\s*(\d+)\b/g)) {
      const [lo, hi] = [Number(m[1]), Number(m[2])];
      if (lo <= o.teamCount && o.teamCount <= hi) teamNumbers.add(lo).add(hi);
    }
  }
  return { key, answer, r, options, whole: options ? optionMatch(answer, options.list) : null, optionNumbers, questionNumbers, teamNumbers, askRanges: o.askRanges, askCap: o.askCap, generic: o.generic === true };
}

export type NumberVerdict =
  | { pass: Exclude<AcceptedRule, 'identity_fact' | 'program_figure'>; detail?: string; source?: OptionSource }
  | { identity: IdentityRule }
  /** Rules 9 to 12 are the caller's: proof, record, program figure, else flagged. `claim`: the traction it is bound to. */
  | { evidence: true; claim: TractionClaim | null };

/** Rules 1 to 8 for the token `token` at [start, end) of the field's scanned text `s`. Pure. */
export function classifyNumber(token: string, v: number, s: string, start: number, end: number, f: FieldRule, ours: readonly string[]): NumberVerdict {
  const t = token.trim();
  // The question's own figure, the team's count and an ask in range echo the form or the record, never a claim.
  if (f.questionNumbers.some((q) => q.v === v && q.unit === unitOf(t))) return { pass: 'question_text' };
  if (f.teamNumbers.has(v)) return { pass: 'team_count' };
  if (f.askRanges.some(([lo, hi]) => v >= lo && v <= hi) && v <= f.askCap) return { pass: 'ask_in_range' };
  // v3.9.5 review B3: traction context first; no option, choice or identity rule passes a traction figure.
  const claim = tractionContext(s, start, end);
  if (claim) return { evidence: true, claim };
  // Review round 2 (SF1): on a generic check, and for any year-shaped number, counted things after it ("2000 startups",
  // "12 pilots") are traction too, unless the whole answer is an option the form itself lists (never the agent's).
  const formWhole = !!f.whole && f.options?.source !== 'agent';
  const counted = (f.generic && !formWhole) || isYear(t) ? countedAfter(s, start, end) : null;
  if (counted) return { evidence: true, claim: counted };
  if (f.whole) return { pass: 'option_text', detail: f.whole.join(', '), source: f.options!.source };
  if (f.optionNumbers.has(v)) return { pass: 'option_text', detail: 'a number in one of the form\'s options', source: f.options!.source };
  // A short choice-shaped answer to a field of no known type is read as what it is before its words are ("3 Month
  // Program" is not a duration); a catalog or live-form field's answer never is.
  if (!f.r && !f.options && BARE_SMALL.test(t) && choiceLike(f.answer)) return { pass: 'choice_like' };
  // A team-size field's number is the team count's alone (rule 3): one that is not the team's is never an identity fact.
  const identity = f.r?.kind === 'team_size' ? null : identityContext(s, start, end, { label: f.r?.label }, ours, token);
  if (identity) return { identity };
  if (isYear(t)) return { pass: 'year' };
  return { evidence: true, claim: null };
}

/** The reason an unsupported number carries (the token is never repeated in it). */
export const NUMBER_REASON = {
  traction_unproven: (claim: TractionClaim) =>
    `looks like a traction figure (${claim}) with no matching proof or record fact; add a proof item or record it, or remove it`,
  no_context:
    "a number no rule covers: not the form's option or question text, an identity fact, a year, the program's figure, or a record or proof fact; if it is the form's own option pass field_options, else say what it is or remove it",
} as const;

/** The agent line naming the number rule, whenever a number was flagged or passed by a rule. */
export const NUMBER_RULE_NOTE =
  "Number rule: a number passes as the form's option or question text, an identity fact the builder states (ownership, funding, visa, dates, team, contact), a year, the program's figure, or a record or proof fact; a traction figure needs proof or a record fact. accepted lists each pass with its rule.";

/** The most accepted numbers a check lists; the rest are counted in `accepted_more`. */
export const ACCEPTED_MAX = 40;
