/**
 * v3.8 G-B N: what the draft check reads from the builder's record beyond numbers and links. Pure.
 *
 * - `contradictions`: a clear first-person claim a record fact contradicts (where the builder lives, their name, the
 *   company's stage, the amount raised, the team's size). Conservative: a statement it cannot place (a city, a region,
 *   a third person) is never read as a contradiction.
 * - `ownLink`: an X or Telegram profile link of a record handle, or the project's or company's own account.
 * - `statedRanges` and `isAskField`: the amounts a program says a builder may ask for, and the field that asks.
 *
 * Design: docs/design-docs-and-implementation-plans/v3.8-g-b-n-draft-check-record.md.
 */
import type { SubmissionRequirement } from '../v5/program-file';
import type { BuilderRecord } from './record';
import type { ProofKind } from './proof';

export type Contradiction = { field: string; record_field: string; record_fact: string; detail: string };

const lower = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
/** Letters and digits only, lower case ("EarnKit AI" and "earnkit_ai" read "earnkitai"). */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Country names by lower-case name (Intl region names, plus the common short forms), to a two-letter code. */
const COUNTRIES: ReadonlyMap<string, string> = (() => {
  const m = new Map<string, string>();
  const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (const a of A) for (const b of A) {
    let n: string | undefined;
    try {
      n = names.of(a + b);
    } catch {
      n = undefined; // not a region code Intl knows
    }
    if (n && !/\d/.test(n)) m.set(n.toLowerCase(), a + b);
  }
  for (const [k, v] of Object.entries({
    us: 'US', 'u.s.': 'US', usa: 'US', 'u.s.a.': 'US', 'united states of america': 'US', america: 'US', 'the states': 'US',
    uk: 'GB', 'u.k.': 'GB', 'great britain': 'GB', britain: 'GB', england: 'GB', scotland: 'GB', wales: 'GB', uae: 'AE', 'south korea': 'KR',
  })) m.set(k, v);
  return m;
})();

/** The country a place names, by its whole text or a comma part ("San Francisco, USA"), else null. Pure. */
export function countryOf(place: string): string | null {
  const parts = place.split(',').map((p) => lower(p).replace(/^the /, '').replace(/[.!?;:]+$/, ''));
  for (const p of [lower(place).replace(/^the /, ''), ...parts.reverse()]) {
    const c = COUNTRIES.get(p) ?? COUNTRIES.get(`the ${p}`);
    if (c) return c;
  }
  return null;
}

/** "I live in", "I'm based in", "I am located in", "I reside in", and a sentence opening "Based in X, I". */
const LIVE_RE = /\bI(?:'m|’m| am)?\s+(?:currently\s+|now\s+)?(?:live|living|based|located|reside|residing)\s+(?:in|out of)\s+([^.;:!?\n()]+?)(?=\s+(?:and|with|where|since|for|but|while)\b|[.;:!?\n()]|$)|(?:^|[.!?]\s+)(?:currently\s+)?based\s+in\s+([^;:!?\n()]+?),\s+I\b/gi;
const NAME_RE = /\b[Mm]y (?:full )?name is\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)*)/gu;
const STAGES: [RegExp, NonNullable<BuilderRecord['company']['stage']>][] = [
  [/\b(?:we are|we're|we’re|currently|still)\s+(?:at\s+|in\s+)?(?:the\s+|an?\s+)?idea[- ]stage\b/i, 'idea'],
  [/\b(?:we are|we're|we’re|currently|still)\s+(?:at\s+|in\s+)?(?:the\s+)?(?:building|build)[- ]stage\b/i, 'building'],
  [/\b(?:we are|we're|we’re|currently|still)\s+(?:at\s+|in\s+)?(?:the\s+)?pre[- ]?launch\b/i, 'pre_launch'],
];
/** "We have not launched" rules out a launched record. ("We launched" is not read: a beta launch is not the stage.) */
const NOT_LAUNCHED_RE = /\b(?:we|i)\s+(?:have not|haven't|haven’t)\s+(?:yet\s+)?launched\b/i;
const NOT_RAISED_RE = /\b(?:we|i)\s+(?:have not|haven't|haven’t|did not|didn't|didn’t)\s+raised?\s+(?:any\s+)?(?:outside\s+|external\s+)?(?:money|funding|capital|funds)\b|\bwe are (?:fully\s+)?bootstrapped\b/i;
/** "raised $2.65M", "raised about 500k", "raised over $1 million". */
const RAISED_RE = /\braised\s+(?:a total of\s+)?(about|around|roughly|nearly|almost|approximately|over|more than|at least)?\s*((?:USD\s?|\$)?\d[\d,]*(?:\.\d+)?)\s*(k|m|b|thousand|million|billion)?\b(?!\s*(?:%|x\b))/gi;
const TEAM_RE = /\b(?:a team of|team of)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b|\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)[- ]person team\b/gi;
const WORD_N: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** The sentence holding `index` up to it, lower case. */
function before(text: string, index: number): string {
  const head = text.slice(0, index);
  const start = Math.max(head.lastIndexOf('.'), head.lastIndexOf('!'), head.lastIndexOf('?'), head.lastIndexOf('\n'), head.lastIndexOf(';'));
  return lower(head.slice(start + 1));
}

/** The country names of more than two letters, longest first, as whole phrases. */
const COUNTRY_RE = new RegExp(
  `(?<!\\p{L})(${[...COUNTRIES.keys()].filter((k) => k.length > 2).sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}])`,
  'gu',
);
/**
 * Every country a place names ("United States; also works from India" names US and IN): its `countryOf`, plus each
 * country name in it as a whole phrase. The two-letter short forms ("us", "uk") count only in capitals, so "ask us" is
 * no country. Pure.
 */
export function countriesOf(place: string): string[] {
  const found = new Set<string>();
  const whole = countryOf(place);
  if (whole) found.add(whole);
  for (const m of lower(place).matchAll(COUNTRY_RE)) {
    const c = COUNTRIES.get(m[1]);
    if (c) found.add(c);
  }
  for (const m of place.matchAll(/\b(US|UK)\b/g)) found.add(m[1] === 'US' ? 'US' : 'GB');
  return [...found];
}

/**
 * The record's countries: `based_country` (the default, first) and every country `location` names. A builder who
 * works from two countries lives in either.
 */
function recordCountries(person: BuilderRecord['person']): string[] {
  return [...new Set([...(person.based_country ? [person.based_country] : []), ...(person.location ? countriesOf(person.location) : [])])];
}

/** A field asking where the builder lives (country, location, residence), not the company's or an event's place. */
function ownPlaceField(r: SubmissionRequirement): boolean {
  const label = `${r.label} ${r.key.replace(/_/g, ' ')}`;
  return r.from === 'builder' && /\b(?:country|location|residence|reside|based|live)\b/i.test(label)
    && !/organi[sz]ation|company|incorporat|registered|entity|business|legal|team|project|event|hackathon|target|users|market|customers|citizenship|nationality/i.test(label);
}

/**
 * A name field the builder answers with their own name (not the company's, project's or a teammate's; "Founder 1" is
 * the builder, "Founder 2" or a second founder is not). Pure.
 */
export function ownNameField(r: SubmissionRequirement): 'full' | 'first' | 'last' | null {
  if (r.from !== 'builder' || r.kind !== 'contact') return null;
  const label = `${r.label} ${r.key.replace(/_/g, ' ')}`;
  if (!/\bname\b/i.test(label) || /user ?name|company|project|organi[sz]ation|team|co-?founder|other|business|entity|legal|email|member|partner|reference|contact person/i.test(label)) return null;
  if (/\b(?:founder|member|person)\s*#?\s*[2-9]\b|\b(?:second|2nd|third|3rd|fourth|4th)\b/i.test(label)) return null;
  return /\bfirst\b/i.test(label) ? 'first' : /\b(last|sur)/i.test(label) ? 'last' : 'full';
}

/** True when no word of `stated` is a word of `name` (case and accents aside). */
function nameDiffers(stated: string, name: string): boolean {
  const words = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 2);
  const own = new Set(words(name));
  const said = words(stated);
  return said.length > 0 && own.size > 0 && !said.some((w) => own.has(w));
}

/** The amount a raise phrase states, in dollars. */
function raisedAmount(num: string, unit: string | undefined): number {
  const base = Number(num.replace(/^USD\s?|\$/i, '').replace(/,/g, ''));
  const u = (unit ?? '').toLowerCase();
  return base * (u === 'k' || u === 'thousand' ? 1e3 : u === 'm' || u === 'million' ? 1e6 : u === 'b' || u === 'billion' ? 1e9 : 1);
}

/**
 * Each claim in `fields` that a record fact contradicts, one per claim. Only facts the record holds are compared; a
 * claim it cannot place is not one. Pure.
 */
export function contradictions(fields: Record<string, string>, form: Map<string, SubmissionRequirement>, record: BuilderRecord): Contradiction[] {
  const out: Contradiction[] = [];
  const { person, company, team } = record;
  const countries = recordCountries(person);
  const country = countries[0];
  const ours = [company.name, ...record.projects.flatMap((p) => [p.name, p.id])].filter((x): x is string => !!x).map(squash).filter((x) => x.length >= 3);
  for (const [key, text] of Object.entries(fields)) {
    if (country) {
      const where = { field: key, record_field: person.location ? 'person.location' : 'person.based_country', record_fact: person.location ?? country };
      for (const m of text.matchAll(LIVE_RE)) {
        const said = countryOf((m[1] ?? m[2] ?? '').trim());
        if (said && !countries.includes(said)) out.push({ ...where, detail: `"${m[0].trim()}"` });
      }
      const r = form.get(key);
      const said = r && ownPlaceField(r) && text.trim().length <= 80 ? countryOf(text.trim()) : null;
      if (said && !countries.includes(said)) out.push({ ...where, detail: `"${text.trim()}"` });
    }
    if (person.name) {
      for (const m of text.matchAll(NAME_RE))
        if (nameDiffers(m[1], person.name)) out.push({ field: key, record_field: 'person.name', record_fact: person.name, detail: `"${m[0].trim()}"` });
      const r = form.get(key);
      const kind = r ? ownNameField(r) : null;
      const value = text.trim();
      if (kind && value && value.length <= 80) {
        const [first, ...rest] = person.name.trim().split(/\s+/);
        const own = kind === 'first' ? first : kind === 'last' ? rest.join(' ') : person.name;
        if (own && nameDiffers(value, own)) out.push({ field: key, record_field: 'person.name', record_fact: person.name, detail: `"${value}"` });
      }
    }
    if (company.stage) {
      const stated = STAGES.find(([re]) => re.test(text))?.[1];
      const notLaunched = NOT_LAUNCHED_RE.test(text);
      if ((stated && stated !== company.stage) || (notLaunched && company.stage === 'launched'))
        out.push({ field: key, record_field: 'company.stage', record_fact: company.stage, detail: stated ?? 'not launched' });
    }
    if (company.raised_usd !== undefined) {
      const raised = company.raised_usd;
      const nm = NOT_RAISED_RE.exec(text);
      if (nm && raised > 0) out.push({ field: key, record_field: 'company.raised_usd', record_fact: String(raised), detail: `"${nm[0]}"` });
      for (const m of text.matchAll(RAISED_RE)) {
        // Whose raise: we, I, the company or the project, or no subject at all. Another company's is not read.
        const subject = before(text, m.index).replace(/\b(?:have|has|had|already|so far|to date|in total|together|,)\s*/g, ' ').trim().split(/\s+/).filter(Boolean).at(-1) ?? '';
        if (subject && !['we', 'i', "we've", "i've", 'we’ve', 'i’ve'].includes(subject) && !ours.includes(squash(subject))) continue;
        const said = raisedAmount(m[2], m[3]);
        const q = (m[1] ?? '').toLowerCase();
        const off = ['over', 'more than', 'at least'].includes(q) ? said > raised : raised === 0 ? said > 0 : Math.abs(said - raised) / raised > 0.1;
        if (off) out.push({ field: key, record_field: 'company.raised_usd', record_fact: String(raised), detail: `"${m[0].trim()}"` });
      }
    }
    if (team.length > 0) {
      for (const m of text.matchAll(TEAM_RE)) {
        const raw = (m[1] ?? m[2]).toLowerCase();
        const n = WORD_N[raw] ?? Number(raw);
        if (n !== team.length) out.push({ field: key, record_field: 'team', record_fact: `${team.length} listed`, detail: `"${m[0].trim()}"` });
      }
    }
  }
  return out;
}

// v3.9.2: a GitHub profile is the builder's own too, read only against `github` (review NB5).
const PROFILE_RE = /^https:\/\/(?:www\.|mobile\.)?(x\.com|twitter\.com|t\.me|telegram\.me|github\.com)\/@?([A-Za-z0-9_-]{2,39})$/;
const OWN_PREFIX = ['get', 'use', 'try', 'join', 'the'];
const OWN_SUFFIX = ['ai', 'hq', 'app', 'labs', 'xyz', 'io', 'dao', 'fi', 'official', 'inc'];
const LEGAL = /\b(inc|llc|ltd|limited|corp|corporation|gmbh|co)\.?$/i;

/** v3.9.2 (review NB5): the owner segment of a GitHub repo link ("https://github.com/earnkitai/earnkit": earnkitai). */
const GITHUB_OWNER_RE = /^https:\/\/(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/[^/\s]+/i;

/**
 * The record's handles and own names an X or Telegram profile link may carry, and (v3.9.2, review NB5) the GitHub
 * accounts a GitHub profile link may name: the team's `github`, the signed-in `login`, and the owner of a record
 * project's GitHub repo. GitHub names are their own namespace, so no X handle or name guess counts there. Pure.
 */
export function ownHandles(record: BuilderRecord, login?: string | null): { handles: Set<string>; names: string[]; github: Set<string> } {
  const handles = new Set(
    [record.person.x, record.person.telegram, ...record.team.flatMap((m) => [m.x, m.github])].filter((x): x is string => !!x).map((h) => h.trim().replace(/^@/, '').toLowerCase()),
  );
  const raw = [record.company.name, record.company.name?.replace(LEGAL, ''), ...record.projects.flatMap((p) => [p.name, p.id])];
  const names = [...new Set(raw.filter((x): x is string => !!x).map(squash).filter((x) => x.length >= 4))];
  const github = new Set(
    [...record.team.map((m) => m.github), login, ...record.projects.map((p) => (p.repo_url ? GITHUB_OWNER_RE.exec(p.repo_url)?.[1] : undefined))]
      .filter((x): x is string => !!x).map((h) => h.trim().replace(/^@/, '').toLowerCase()),
  );
  return { handles, names, github };
}

/**
 * True when `link` (normalized: lower case, https, no query or trailing slash) is an X or Telegram profile of a record
 * handle, or the project's or company's own account: the handle is the name, or the name with one known prefix or
 * suffix ("earnkitai", "getearnkit"). A post link is not a profile. A GitHub profile only of an account in `github`. Pure.
 */
export function ownLink(link: string, own: { handles: Set<string>; names: string[]; github?: Set<string> }): boolean {
  const m = PROFILE_RE.exec(link);
  if (!m) return false;
  const handle = m[2].toLowerCase();
  if (m[1] === 'github.com') return own.github?.has(handle) ?? false;
  if (own.handles.has(handle)) return true;
  const h = squash(handle);
  return own.names.some((n) => h === n || OWN_PREFIX.some((p) => h === p + n) || OWN_SUFFIX.some((s) => h === n + s));
}

/** An amount as written in a range: "$10,000", "20k", "EUR 5,000". */
const AMT = String.raw`(?:USDC?\s?|EUR\s?|€|\$)?(\d[\d,]*(?:\.\d+)?)\s?(k|m)?\b`;
const RANGE_RE = new RegExp(String.raw`(?:from\s+|between\s+)?${AMT}\s*(?:USDC?|EUR|USD)?\s*(?:-|–|to|and)\s*${AMT}`, 'gi');
const CAP_RE = new RegExp(String.raw`\b(?:up to|maximum(?: of)?|max\.?|at most|no more than|capped at)\s+${AMT}`, 'gi');
const amt = (n: string, u?: string) => Number(n.replace(/,/g, '')) * ({ k: 1e3, m: 1e6 }[(u ?? '').toLowerCase() as 'k' | 'm'] ?? 1);

/** The amount ranges a text states ("500-20,000 USDC", "from $10,000 to $50,000", "up to $10,000"). Pure. */
export function statedRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const m of text.matchAll(RANGE_RE)) {
    // "and" joins a range only after "between".
    if (/\band\b/i.test(m[0]) && !/^between/i.test(m[0])) continue;
    const lo = amt(m[1], m[2]);
    const hi = amt(m[3], m[4]);
    if (lo < hi) out.push([lo, hi]);
  }
  for (const m of text.matchAll(CAP_RE)) out.push([0, amt(m[1], m[2])]);
  return out;
}

/** A field asking the amount the builder requests: the builder's own choice, inside the program's stated range. Pure. */
export function isAskField(r: SubmissionRequirement): boolean {
  if (r.from !== 'builder') return false;
  const label = `${r.label} ${r.key.replace(/_/g, ' ')}`;
  return /\b(?:request(?:ed|ing)?|ask(?:ed|ing)?)\b[^?]*\b(?:amount|funding|grant|budget)\b|\b(?:amount|funding)\b[^?]*\brequest|\bgrant amount\b|how much (?:money|funding)[^?]*\b(?:request|need|ask)/i.test(label);
}

/**
 * v3.9 proof-first (#159): the first-person traction and team claims the draft check asks proof for, each with the
 * proof kinds that hold it. Narrow on purpose: a number of users, customers, downloads or revenue; "we are live"; and
 * past work said as past ("previously built", "exited"). A sentence with no first-person word (we, our, I, my) is
 * someone else's and never read.
 */
const CLAIMS: { kind: ProofKind; re: RegExp; held: readonly ProofKind[] }[] = [
  { kind: 'revenue', re: /\d[\d,.]*\s?(?:k|m)?\+?\s+paying\s+(?:customers|users|clients|teams)\b|(?:\$|usd\s?)\d[\d,.]*\s?(?:k|m|b)?\s+(?:in\s+)?(?:revenue|mrr|arr|sales)\b|\b(?:revenue|mrr|arr)\s+(?:of|is|at|reached|hit)\s+(?:\$|usd\s?)?\d/i, held: ['revenue'] },
  { kind: 'users', re: /\d[\d,.]*\s?(?:k|m)?\+?\s+(?:active\s+|monthly\s+|weekly\s+|daily\s+|registered\s+)?(?:users|customers|members|wallets|signups|sign-ups|subscribers)\b/i, held: ['users', 'revenue', 'onchain'] },
  { kind: 'downloads', re: /\d[\d,.]*\s?(?:k|m)?\+?\s+(?:weekly\s+|monthly\s+)?(?:downloads|installs)\b/i, held: ['downloads'] },
  { kind: 'live_site', re: /\b(?:we are|we're|we’re|it is|it's|it’s|(?:our|the)\s+(?:app|product|site))\s+(?:now\s+|already\s+)?live\b/i, held: ['live_site', 'onchain'] },
  { kind: 'team_work', re: /\b(?:previously|before this|in the past|prior to this)\b[^.!?\n]{0,60}?\b(?:built|founded|co-founded|shipped|sold|exited|led)\b|\b(?:exited|acquired by)\b/i, held: ['team_work', 'release', 'repo'] },
];
const FIRST_PERSON = /\b(?:we|we're|we’re|we've|we’ve|our|us|i|i'm|i’m|i've|i’ve|my)\b/i;

export type UnprovenClaim = { field: string; proof_kind: ProofKind; detail: string };

/** Each claim in `fields` with no proof item of a kind that holds it, one per kind per field. Pure. */
export function unprovenClaims(fields: Record<string, string>, proof: readonly { kind: ProofKind }[]): UnprovenClaim[] {
  const have = new Set(proof.map((p) => p.kind));
  const out: UnprovenClaim[] = [];
  for (const [key, text] of Object.entries(fields)) {
    const sentences = text.split(/(?<=[.!?])\s+|\n+/);
    for (const c of CLAIMS) {
      if (c.held.some((k) => have.has(k))) continue;
      const hit = sentences.map((s) => (FIRST_PERSON.test(s) ? c.re.exec(s) : null)).find(Boolean);
      if (hit) out.push({ field: key, proof_kind: c.kind, detail: `"${hit[0].trim()}"` });
    }
  }
  return out;
}
