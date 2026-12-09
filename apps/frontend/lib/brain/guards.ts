/**
 * Brain v1 A6: the rules an event must pass before `report` records it. The brain sees only what a bot reports, so
 * these rules decide what it records and what it refuses to record; each refusal is one short reason that names the
 * check that failed.
 *
 * The decisions are pure functions (`prepare`, `basisProblem`, `stageProblem`, `sendProblem`); `guard` is the thin
 * loader that reads the facts they need inside the report's transaction, under the project's row lock.
 *
 * 1. Approvals are never untrusted: `founder_yes`, `gate_asked`, `list_mark`, `template_approved`,
 *    `legal_review_logged`, `privacy_review_logged`, `offer_set`, `stage_change` and every side effect are refused
 *    with `source: untrusted`.
 * 2. Plain events are data: after the secret scrub the MCP route uses, every string longer than 500 characters is
 *    cut to 500 and the payload gets `truncated: true`, whatever the source. An event whose type reads as inbound
 *    text (`inbound_`, `reply_`, `dm_`, `message_`, `email_`, `comment_`, `mention_`, or ending `_received`) is
 *    stored with source `untrusted` whatever the bot said (`storedSource`).
 * 3. `founder_yes` carries `gate` (checkin's GATE_NAME form) and `quote` (the founder's own words, 1 to 500
 *    characters). `gate_asked` carries `gate`.
 * 4. Basis: a `post`, `refund_request` or `deploy` in state `intended` names `basis`, the id of a trusted
 *    `founder_yes` event of the same project whose gate is the action's own: `post` for a post, `refund` for a
 *    refund request, `deploy` for a deploy, each newer than 7 days. For a deploy the yes for the gate `standing_ok`
 *    is also enough, at any age. A yes for a stage move, or for any other gate, is never a basis. The basis id is
 *    kept in the stored payload.
 * 5. `stage_change` carries `to`. The moves: discover>intake, intake>validate, validate>build, validate>killed,
 *    build>sell, sell>deliver, deliver>sell, deliver>validate, deliver>killed, killed>validate. The gate of a move is
 *    named `<from>><to>`, for example `validate>build`. It is recorded only when a trusted `founder_yes` for that gate
 *    exists from the time the project entered its stage. A project with `sensitive_data` moving to `build` also
 *    needs a `privacy_review_logged` event. A move out of `killed` makes the project live again, so it is refused
 *    while the founder already has 3 live projects (projects.ts LIVE_MAX), the same cap a new project meets.
 * 6. `send` in state `intended` needs: a `channel` (x_dm, x_reply, email, whatsapp, linkedin, other); a
 *    `legal_review_logged` event; `recipient` whose latest `list_mark` is `go`, or, for a warm-intro note,
 *    `intro_for` naming a person whose latest mark is `warm_intro` with `recipient` equal to that mark's `mutual`;
 *    and `template` and `version` matching a `template_approved` event. A warm-intro note is refused when the mutual's
 *    own latest mark is `skip`. At most 25 first messages (`kind: first`, the default; the others are `follow_up`
 *    and `reply`) are recorded per project per UTC day; a `follow_up` or `reply` to a person the project has no
 *    earlier send to (not failed) counts as a first message, and is stored with `counts_as_first: true`.
 *    People are compared trimmed, lower-case, without a leading x.com or twitter.com address, a trailing slash or a
 *    leading @, and stored that way. Template names are compared trimmed and lower-case. An optional payload field
 *    sent as null (`intro_for: null`, `kind: null`) reads as not sent, and is not stored.
 * 7. `legal_review_logged` and `privacy_review_logged` are plain trusted events with an optional short `note`.
 * 8. `payment_reported` (B1, money.ts) carries a Stripe id to look up, or a stated amount and currency; it is never
 *    accepted as untrusted. Any other type is a plain record.
 * 9. A stored `stage_change` also closes the project's `running` runs of the stage it leaves (report.ts).
 * 10. C1: `offer_set` carries the offer and seller fields (offer.ts), any of them, each checked; a key outside the
 *    list is refused by name. It is recorded only when a trusted `founder_yes` exists for the gate `first_offer` or
 *    `intake>validate` (the founder's yes on the first-offer card), at any time in the project's life. A project in
 *    stage `killed` takes no offer. `sensitive_data` may go from false to true at any time; from true back to false
 *    only after a `privacy_review_logged` event exists for the project. Once the project has its first send
 *    (`first_send_at`), an `offer_set` that changes a field the terms page shows (offer.ts PAGE_FIELDS: the product,
 *    promise, price, currency, period, delivery days and the seller fields) is recorded only when a trusted
 *    `founder_yes` for the gate `offer_change` exists from the last 7 days; `payment_link_url` and `sensitive_data`
 *    never need it, and neither does a report that repeats the stored values.
 */
import type postgres from 'postgres';
import { scrubSecrets } from '../v5/secrets';
import { GATE_NAME } from './checkin';
import { FIRST_MESSAGES_RANGE } from './limits';
import { UNTRUSTED_PAYMENT, readPayment } from './money';
import { KILLED_OFFER, NO_OFFER_CHANGE_YES, NO_OFFER_YES, OFFER_CHANGE_GATE, OFFER_CHANGE_MAX_AGE_MS, OFFER_GATES, PAGE_FIELDS, SENSITIVE_STAYS, changedPageFields, readOffer, type OfferFields } from './offer';
import { KINDS, ROLES, STAGES, appliesTo, isKind, isStage, stepsFor, type Role, type Stage } from './playbook';
import { IDEA_MAX, LIVE_MAX, ideaText, intakeKind, type Project } from './projects';

export const EVENT_STATES = ['intended', 'done', 'failed'] as const;
export type EventState = (typeof EVENT_STATES)[number];
export const SOURCES = ['trusted', 'untrusted'] as const;
export type Source = (typeof SOURCES)[number];
/** Events that say a bot is about to act, or has acted, on the world. */
export const SIDE_EFFECT_TYPES = ['send', 'post', 'refund_request', 'deploy'] as const;
export const isSideEffect = (type: string): boolean => (SIDE_EFFECT_TYPES as readonly string[]).includes(type);
/** Events that record the founder's decision or a review: with the side effects, never accepted as untrusted. */
export const APPROVAL_TYPES: readonly string[] = [
  'founder_yes', 'gate_asked', 'list_mark', 'template_approved', 'legal_review_logged', 'privacy_review_logged', 'offer_set', 'stage_change',
  // v1.1: the Chief's own call, which decides the steps served: never taken from inbound text.
  'intake_classified',
];
/** v1.1: the event that records the intake class on the project (`flags.intake_kind`). */
export const INTAKE_CLASSIFIED = 'intake_classified';
export const KIND_NEEDED = `intake_classified needs payload.kind: one of ${KINDS.join(', ')}`;
export const KIND_ONLY_IN_INTAKE = 'intake_classified is recorded only while the project is in intake';
/** v1.1 review: the class is the Chief's call. */
export const KIND_CHIEF_ONLY = 'intake_classified comes from the Chief only';
/** v1.1 review: a project stopped in discover or intake has no checked offer to come back to. */
export const NEVER_VALIDATED = 'this project was stopped before it passed intake: start a new project with the idea';
/** Types later tasks build: refused until then, so nothing stores an unchecked one. None are left after C1. */
export const NOT_YET_TYPES: readonly string[] = [];
export const CHANNELS = ['x_dm', 'x_reply', 'email', 'whatsapp', 'linkedin', 'other'] as const;
export const MARKS = ['go', 'skip', 'warm_intro'] as const;
export type MarkName = (typeof MARKS)[number];
export const SEND_KINDS = ['first', 'follow_up', 'reply'] as const;
/** The gate a founder's standing OK is logged under (defaults.md: drafting, deploys, logging; not DMs or posts). */
export const STANDING_OK = 'standing_ok';
export const EXCERPT_MAX = 500;
export const QUOTE_MAX = 500;
export const NOTE_MAX = 500;
export const PERSON_MAX = 200;
export const TEMPLATE_NAME_MAX = 60;
export const BASIS_MAX_AGE_MS = 7 * 24 * 3_600_000;
export const REVIEW_AFTER_MS = 30 * 24 * 3_600_000;
/** First messages recorded per project per UTC day, at most: the top of the sitting range in limits.ts. */
export const FIRST_SENDS_PER_DAY = FIRST_MESSAGES_RANGE[1];

export const MOVES: Readonly<Record<Stage, readonly Stage[]>> = {
  discover: ['intake', 'killed'],
  intake: ['validate', 'killed'],
  validate: ['build', 'killed'],
  build: ['sell', 'killed'],
  sell: ['deliver', 'killed'],
  deliver: ['sell', 'validate', 'killed'],
  killed: ['validate'],
};
/** The name of the gate for a stage move, in checkin's GATE_NAME form. Pure. */
export const gateFor = (from: Stage, to: Stage): string => `${from}>${to}`;

export const NOT_YET = 'not available yet';
export const UNTRUSTED_APPROVAL = 'an approval or a side effect cannot come from an untrusted source';
export const NO_LEGAL_REVIEW = 'no legal_review_logged event for this project: log the legal review first';
export const NO_MARK = 'the recipient has no list_mark: the founder marks the buyer list first';
export const MARKED_SKIP = 'the recipient is marked skip on the buyer list';
export const MARKED_WARM = 'the recipient is marked warm_intro: send the intro note to the mutual contact and name the person in intro_for';
export const NOT_WARM = 'intro_for names a person whose latest list_mark is not warm_intro';
export const NOT_MUTUAL = 'a warm-intro note goes only to the mutual contact named in the list_mark';
export const NO_TEMPLATE = 'no template_approved event for this template and version';
export const DAY_LIMIT = `the limit of ${FIRST_SENDS_PER_DAY} first messages a day for one project is reached`;
export const NO_CHANNEL = `send needs channel: one of ${CHANNELS.join(', ')}`;
export const NO_PRIVACY_REVIEW = 'this project holds sensitive data: report privacy_review_logged before the change to build';
/** v1.1 F: the idea the founder picked in discover is stored on the project when it moves to intake. */
export const NO_PICKED_IDEA = `stage_change to intake needs payload.idea: the idea the founder picked, in plain words, at most ${IDEA_MAX} characters`;
/** v1.1 I: intake ends only when each helper role has done its step. */
export const helpersMissingReason = (missing: string[]): string => `intake is not finished: no done run for ${missing.join(', ')}. Hand the step over, then report stage_change again`;
/** v1.1 K: a reply to a person marked warm_intro who has written in is allowed. The payload fields of an inbound event that name its sender. */
export const SENDER_FIELDS = ['from', 'sender', 'author'] as const;
/** v1.1 J: the stage moved on the founder's yes alone; the reply says what the playbook's exit asked for. */
export const NO_PAYMENT_WARNING = 'Warning: no verified payment yet. The playbook asks for proof before build.';
export const CUSTOMERS_FOR_DELIVER = 10;
export const fewPaymentsWarning = (n: number): string => `Warning: ${n} verified payments. The playbook asks for ${CUSTOMERS_FOR_DELIVER} customers, or the day 70 review, before deliver.`;
export const TOO_MANY_LIVE = `the founder already has ${LIVE_MAX} projects running, the most one account can run: stop one before this one starts again`;

/** What the rules read of an event (report.ts has already checked its shape and size). */
export type GuardEvent = { type: string; state: EventState; source: Source; channel?: string; basis?: string; payload: Record<string, unknown> };
type Payload = Record<string, unknown>;
/** Who reports the event. `owner`: an EarnKit owner account, which may name EarnKit in its offer (v1.1). */
export type By = { owner?: boolean; /** v1.1 review: the role that reports. */ role?: Role };
export type Prepared = { ok: true; payload: Payload } | { ok: false; reason: string };
const no = (reason: string): Prepared => ({ ok: false, reason });

const PROFILE_ADDRESS = /^(https:\/\/)?(x|twitter)\.com\//;
/**
 * A person as the list names them: trimmed, lower-case, without a leading `https://x.com/`, `https://twitter.com/`,
 * `x.com/` or `twitter.com/`, a trailing slash or a leading @. '' for anything but a usable string. Pure.
 */
export function person(v: unknown): string {
  if (typeof v !== 'string') return '';
  const s = v.trim().toLowerCase().replace(PROFILE_ADDRESS, '').replace(/\/+$/, '').replace(/^@+/, '').trim();
  return s.length <= PERSON_MAX ? s : '';
}
/** A template's name as compared: trimmed, lower-case. '' when missing or too long. Pure. */
export function templateName(v: unknown): string {
  if (typeof v !== 'string') return '';
  const s = v.trim().toLowerCase();
  return s.length <= TEMPLATE_NAME_MAX ? s : '';
}
/** A template version: a positive whole number, as a number or its digits. Null otherwise. Pure. */
export function templateVersion(v: unknown): number | null {
  const n = typeof v === 'string' && /^[1-9][0-9]{0,8}$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 1e9 ? n : null;
}
const isGate = (v: unknown): v is string => typeof v === 'string' && GATE_NAME.test(v);
const shortNoteProblem = (v: unknown): boolean => v !== undefined && v !== null && (typeof v !== 'string' || v.length > NOTE_MAX);

/** A string of at most EXCERPT_MAX characters, never ending on half of a surrogate pair. */
function cut(s: string): string {
  const out = s.slice(0, EXCERPT_MAX);
  return /[\uD800-\uDBFF]$/.test(out) ? out.slice(0, -1) : out;
}
/**
 * Untrusted data as it is stored: secrets scrubbed, then every string (and key) longer than 500 characters cut to
 * 500. `truncated` says whether anything was cut. Pure.
 */
export function excerpt(payload: Payload): { payload: Payload; truncated: boolean } {
  let truncated = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (v.length <= EXCERPT_MAX) return v;
      truncated = true;
      return cut(v);
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [walk(k) as string, walk(x)]));
    return v;
  };
  const out = walk(scrubSecrets(payload).value) as Payload;
  return { payload: truncated ? { ...out, truncated: true } : out, truncated };
}

/** Event types that read as text from outside: stored as `untrusted` whatever the bot said. */
export const INBOUND_TYPE = /^(inbound|reply|dm|message|email|comment|mention)_|_received$/;
/** The source an event is stored with: `untrusted` for an inbound type, else what the bot said. Pure. */
export const storedSource = (type: string, source: Source): Source => (INBOUND_TYPE.test(type) ? 'untrusted' : source);

/**
 * The checks that need no stored fact, and the payload as it will be stored (people, template names and versions
 * in their compare form; untrusted text as an excerpt). Pure.
 */
export function prepare(e: GuardEvent, by: By = {}): Prepared {
  if (NOT_YET_TYPES.includes(e.type)) return no(NOT_YET);
  if (e.source === 'untrusted') {
    if (e.type === 'payment_reported') return no(UNTRUSTED_PAYMENT);
    if (APPROVAL_TYPES.includes(e.type) || isSideEffect(e.type)) return no(UNTRUSTED_APPROVAL);
    return { ok: true, payload: excerpt(e.payload).payload };
  }
  const p = e.payload;
  switch (e.type) {
    case 'founder_yes': {
      if (!isGate(p.gate)) return no('founder_yes needs payload.gate: the short name of the gate, like validate>build or standing_ok');
      if (typeof p.quote !== 'string' || p.quote.trim() === '' || p.quote.length > QUOTE_MAX) return no(`founder_yes needs payload.quote: the founder's own words, 1 to ${QUOTE_MAX} characters`);
      return { ok: true, payload: p };
    }
    case 'gate_asked':
      return isGate(p.gate) ? { ok: true, payload: p } : no('gate_asked needs payload.gate: the short name of the gate, like validate>build');
    case 'list_mark': {
      const recipient = person(p.recipient);
      if (recipient === '') return no('list_mark needs payload.recipient');
      if (!(MARKS as readonly unknown[]).includes(p.mark)) return no(`list_mark needs payload.mark: one of ${MARKS.join(', ')}`);
      if (p.mark !== 'warm_intro') return { ok: true, payload: { ...p, recipient } };
      const mutual = person(p.mutual);
      return mutual === '' ? no('a warm_intro list_mark needs payload.mutual: the contact who makes the intro') : { ok: true, payload: { ...p, recipient, mutual } };
    }
    case 'template_approved': {
      const template = templateName(p.template);
      const version = templateVersion(p.version);
      if (template === '') return no(`template_approved needs payload.template: a name of at most ${TEMPLATE_NAME_MAX} characters`);
      if (version === null) return no('template_approved needs payload.version: a positive whole number');
      return { ok: true, payload: { ...p, template, version } };
    }
    case 'legal_review_logged':
    case 'privacy_review_logged':
      return shortNoteProblem(p.note) ? no(`payload.note is at most ${NOTE_MAX} characters`) : { ok: true, payload: p };
    case INTAKE_CLASSIFIED:
      return isKind(p.kind) ? { ok: true, payload: excerpt(p).payload } : no(KIND_NEEDED);
    case 'stage_change':
      return isStage(p.to) ? { ok: true, payload: p } : no(`stage_change needs payload.to: one of ${STAGES.join(', ')}`);
    case 'send': {
      if (e.state !== 'intended') return { ok: true, payload: p };
      // An optional field sent as null reads as not sent: `intro_for: null` is a plain send, not a warm-intro note.
      const sent = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null && v !== undefined));
      if (!(CHANNELS as readonly unknown[]).includes(e.channel)) return no(NO_CHANNEL);
      const recipient = person(p.recipient);
      if (recipient === '') return no('send needs payload.recipient');
      const template = templateName(p.template);
      const version = templateVersion(p.version);
      if (template === '' || version === null) return no('send needs payload.template and payload.version: the approved template it was drafted from');
      const kind = sent.kind ?? 'first';
      if (!(SEND_KINDS as readonly unknown[]).includes(kind)) return no(`payload.kind is one of ${SEND_KINDS.join(', ')}`);
      if (sent.intro_for === undefined) return { ok: true, payload: { ...sent, recipient, template, version, kind } };
      const intro_for = person(sent.intro_for);
      return intro_for === '' ? no('payload.intro_for names the person the intro is for') : { ok: true, payload: { ...sent, recipient, template, version, kind, intro_for } };
    }
    case 'post':
    case 'refund_request':
    case 'deploy':
      return { ok: true, payload: p };
    case 'payment_reported': {
      const read = readPayment(p);
      return read.ok ? { ok: true, payload: { ...read.claim } } : no(read.reason);
    }
    case 'offer_set': {
      const read = readOffer(p, by);
      return read.ok ? { ok: true, payload: { ...read.fields } } : no(read.reason);
    }
    default:
      // A plain record is data whoever sent it: the same scrub and cut as untrusted text.
      return { ok: true, payload: excerpt(p).payload };
  }
}

/** Whether an event needs a basis: a post, a refund request or a deploy about to happen. Pure. */
export const needsBasis = (e: Pick<GuardEvent, 'type' | 'state'>): boolean => e.state === 'intended' && ['post', 'refund_request', 'deploy'].includes(e.type);

export type BasisRow = { type: string; source: string; gate: string | null; created_at: Date };
/** The gate a founder's yes must carry to be the basis of each side effect. */
export const BASIS_GATE: Readonly<Record<string, string>> = { post: 'post', refund_request: 'refund', deploy: 'deploy' };
const BASIS_WORDS: Readonly<Record<string, string>> = { post: 'post', refund_request: 'refund request', deploy: 'deploy' };
/** Why the event named as basis does not allow this side effect, or null. `row` is null when the project has no such event. Pure. */
export function basisProblem(type: string, basis: string | undefined, row: BasisRow | null, now: Date): string | null {
  if (basis === undefined) return `${type} needs basis: the id of the founder_yes event that allows it`;
  if (!row) return 'basis is not an event of this project';
  if (row.source !== 'trusted' || row.type !== 'founder_yes') return 'basis must be a trusted founder_yes event';
  if (row.gate === STANDING_OK) return type === 'deploy' ? null : `the standing OK does not cover a ${BASIS_WORDS[type]}: it needs its own founder_yes`;
  if (row.gate !== BASIS_GATE[type]) return `the founder_yes named in basis is for another gate: a ${BASIS_WORDS[type]} needs a founder_yes whose gate is "${BASIS_GATE[type]}"`;
  return now.getTime() - row.created_at.getTime() > BASIS_MAX_AGE_MS ? 'the founder_yes named in basis is older than 7 days: ask the founder again' : null;
}

/**
 * Why a stage change is not recorded, or null. `yes`: a trusted `founder_yes` for the move's gate exists from the
 * time the project entered its stage. `privacyReviewed`: a `privacy_review_logged` event exists. Pure.
 */
export function stageProblem(project: { stage: Stage; sensitive_data: boolean }, to: Stage, facts: { yes: boolean; privacyReviewed: boolean; /** v1.1 I: intake helper steps with no done run, as `id (Role)`. */ helpersMissing?: string[]; /** v1.1 F: discover to intake names the picked idea. */ idea?: unknown; /** v1.1 review: false when a killed project never entered validate. */ everValidated?: boolean }): string | null {
  const from = project.stage;
  if (!MOVES[from].includes(to)) return `a project in ${from} can move to ${MOVES[from].join(' or ')} only`;
  if (from === 'killed' && facts.everValidated === false) return NEVER_VALIDATED;
  const gate = gateFor(from, to);
  if (!facts.yes)
    return `no founder_yes for the gate "${gate}" since the project entered ${from}: ask the founder, report founder_yes with gate "${gate}" and their words, then report stage_change again`;
  if (to === 'build' && project.sensitive_data === true && !facts.privacyReviewed) return NO_PRIVACY_REVIEW;
  if (from === 'discover' && to === 'intake' && !ideaText.safeParse(facts.idea).success) return NO_PICKED_IDEA;
  if (from === 'intake' && to === 'validate' && facts.helpersMissing && facts.helpersMissing.length > 0) return helpersMissingReason(facts.helpersMissing);
  return null;
}

export type Mark = { mark: string | null; mutual: string | null };
export type SendFacts = {
  legalReviewed: boolean;
  /** The latest list_mark of the recipient, or null. */
  mark: Mark | null;
  /** The latest list_mark of the person named in `intro_for`, or null. */
  introMark: Mark | null;
  templateApproved: boolean;
  /** First messages already recorded for the project this UTC day (not failed). */
  firstToday: number;
  /** Whether the project already has a send to the recipient that did not fail. */
  sentBefore: boolean;
  /** v1.1 K: whether an inbound event of the project, recorded by an earlier report than this one, names the recipient as its sender. */
  wroteFirst?: boolean;
};
/** Whether a send counts toward the day's first messages: a first message, or a follow-up or reply to a person never sent to. Pure. */
export const countsAsFirst = (payload: Payload, f: Pick<SendFacts, 'sentBefore'>): boolean => payload.kind === 'first' || !f.sentBefore;
/** Why a send about to happen is not recorded, or null. `payload` is the prepared one. Pure. */
export function sendProblem(payload: Payload, f: SendFacts): string | null {
  if (!f.legalReviewed) return NO_LEGAL_REVIEW;
  if (payload.intro_for !== undefined) {
    if (!f.introMark || f.introMark.mark !== 'warm_intro') return NOT_WARM;
    if (f.introMark.mutual !== payload.recipient) return NOT_MUTUAL;
    if (f.mark?.mark === 'skip') return MARKED_SKIP;
  } else if (payload.kind === 'reply' && f.wroteFirst === true && f.mark?.mark === 'warm_intro') {
    // v1.1 K: a person the founder marked warm_intro who has since written in may be replied to. The mark is the
    // founder's; the inbound event alone opens nothing, since a bot reports it. No mark and skip refuse as before.
  } else {
    if (!f.mark) return NO_MARK;
    if (f.mark.mark === 'skip') return MARKED_SKIP;
    if (f.mark.mark === 'warm_intro') return MARKED_WARM;
    if (f.mark.mark !== 'go') return NO_MARK;
  }
  if (!f.templateApproved) return NO_TEMPLATE;
  if (countsAsFirst(payload, f) && f.firstToday >= FIRST_SENDS_PER_DAY) return DAY_LIMIT;
  return null;
}

type Tx = postgres.TransactionSql;
const exists = async (tx: Tx, projectId: string, type: string): Promise<boolean> =>
  (await tx`SELECT 1 FROM brain_events WHERE project_id = ${projectId} AND type = ${type} AND source = 'trusted' LIMIT 1`).length > 0;

async function latestMark(tx: Tx, projectId: string, who: string): Promise<Mark | null> {
  const [row] = await tx<Mark[]>`
    SELECT payload->>'mark' AS mark, payload->>'mutual' AS mutual FROM brain_events
    WHERE project_id = ${projectId} AND type = 'list_mark' AND source = 'trusted' AND payload->>'recipient' = ${who}
    ORDER BY id DESC LIMIT 1`;
  return row ?? null;
}

async function sendFacts(tx: Tx, projectId: string, payload: Payload, now: Date): Promise<SendFacts> {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const approved = await tx`
    SELECT 1 FROM brain_events
    WHERE project_id = ${projectId} AND type = 'template_approved' AND source = 'trusted'
      AND payload->>'template' = ${String(payload.template)} AND payload->>'version' = ${String(payload.version)} LIMIT 1`;
  const [sent] = await tx<{ c: number }[]>`
    SELECT count(*)::int AS c FROM brain_events
    WHERE project_id = ${projectId} AND type = 'send' AND state <> 'failed'
      AND (COALESCE(payload->>'kind', 'first') = 'first' OR payload->'counts_as_first' = 'true'::jsonb)
      AND created_at >= ${day} AND created_at < ${new Date(day.getTime() + 24 * 3_600_000)}`;
  const before = await tx`
    SELECT 1 FROM brain_events
    WHERE project_id = ${projectId} AND type = 'send' AND state <> 'failed' AND payload->>'recipient' = ${String(payload.recipient)} LIMIT 1`;
  let wroteFirst = false;
  if (payload.kind === 'reply') {
    const inbound = await tx<{ type: string; who: (string | null)[] }[]>`
      SELECT type, ARRAY[payload->>'from', payload->>'sender', payload->>'author'] AS who FROM brain_events
      WHERE project_id = ${projectId} AND source = 'untrusted' AND created_at < ${now} ORDER BY id DESC LIMIT 2000`;
    wroteFirst = inbound.some((r) => INBOUND_TYPE.test(r.type) && r.who.some((w) => w !== null && person(w) === payload.recipient));
  }
  return {
    wroteFirst,
    legalReviewed: await exists(tx, projectId, 'legal_review_logged'),
    mark: await latestMark(tx, projectId, String(payload.recipient)),
    introMark: typeof payload.intro_for === 'string' ? await latestMark(tx, projectId, payload.intro_for) : null,
    templateApproved: approved.length > 0,
    firstToday: sent.c,
    sentBefore: before.length > 0,
  };
}

/** What the rules read of the project: its stage and marks, and (for `offer_set`) its first send and the page's fields as stored. */
export type GuardProject = { id: string; builder_id: number; stage: Stage; stage_entered_at: Date; sensitive_data: boolean; flags?: Record<string, unknown> } & Pick<Project, 'first_send_at' | (typeof PAGE_FIELDS)[number]>;
/**
 * Whether a new event may be recorded, and its payload as stored. Reads the facts the rules need on the report's
 * transaction; writes nothing. Call it for an event about to be inserted, not for a repeat of a recorded key.
 */
export async function guard(tx: Tx, project: GuardProject, e: GuardEvent, now: Date, by: By = {}): Promise<Prepared> {
  const prepared = prepare(e, by);
  if (!prepared.ok) return prepared;
  let problem: string | null = null;
  if (needsBasis(e)) {
    const [row] =
      e.basis === undefined
        ? []
        : await tx<BasisRow[]>`SELECT type, source, payload->>'gate' AS gate, created_at FROM brain_events WHERE id = ${e.basis} AND project_id = ${project.id}`;
    problem = basisProblem(e.type, e.basis, row ?? null, now);
    // The record shows which yes allowed it.
    if (problem === null) return { ok: true, payload: { ...prepared.payload, basis: e.basis } };
  } else if (e.type === 'stage_change') {
    const to = prepared.payload.to as Stage;
    const yes = MOVES[project.stage].includes(to)
      ? await tx`
          SELECT 1 FROM brain_events
          WHERE project_id = ${project.id} AND type = 'founder_yes' AND source = 'trusted'
            AND payload->>'gate' = ${gateFor(project.stage, to)} AND created_at >= ${project.stage_entered_at} LIMIT 1`
      : [];
    // v1.1 I: the once steps the other roles have in intake, for this project's class, each need a done run.
    let helpersMissing: string[] = [];
    if (project.stage === 'intake' && to === 'validate') {
      const kind = intakeKind({ flags: project.flags ?? {} });
      const need = ROLES.filter((r) => r !== 'chief').flatMap((role) => stepsFor('intake', role).filter((s) => s.cadence === 'once' && (kind === null ? !s.only : appliesTo(s, kind))).map((s) => ({ role, id: s.id })));
      const done = await tx<{ role: string; step_id: string }[]>`
        SELECT DISTINCT role, step_id FROM brain_runs
        WHERE project_id = ${project.id} AND status = 'done' AND outcome IS DISTINCT FROM 'blocked' AND created_at >= ${project.stage_entered_at} AND step_id IN ${tx(need.length > 0 ? need.map((n) => n.id) : [''])}`;
      helpersMissing = need.filter((n) => !done.some((d) => d.role === n.role && d.step_id === n.id)).map((n) => `${n.id} (${n.role})`);
    }
    problem = stageProblem(project, to, { yes: yes.length > 0, privacyReviewed: await exists(tx, project.id, 'privacy_review_logged'), helpersMissing, idea: prepared.payload.idea, everValidated: project.stage !== 'killed' || (await tx`SELECT 1 FROM brain_events WHERE project_id = ${project.id} AND type = 'stage_change' AND payload->>'to' = 'validate' LIMIT 1`).length > 0 });
    // A project that leaves `killed` is live again: the cap a new project meets (the founder's row is locked).
    if (problem === null && project.stage === 'killed') {
      const [live] = await tx<{ c: number }[]>`SELECT count(*)::int AS c FROM brain_projects WHERE builder_id = ${project.builder_id} AND stage <> 'killed'`;
      if (live.c >= LIVE_MAX) problem = TOO_MANY_LIVE;
    }
  } else if (e.type === INTAKE_CLASSIFIED) {
    if (by.role !== 'chief') problem = KIND_CHIEF_ONLY;
    else if (project.stage !== 'intake') problem = KIND_ONLY_IN_INTAKE;
  } else if (e.type === 'offer_set') {
    const yes = await tx`
      SELECT 1 FROM brain_events
      WHERE project_id = ${project.id} AND type = 'founder_yes' AND source = 'trusted' AND payload->>'gate' IN ${tx([...OFFER_GATES])} LIMIT 1`;
    if (project.stage === 'killed') problem = KILLED_OFFER;
    else if (yes.length === 0) problem = NO_OFFER_YES;
    // Once a project holds sensitive data, the mark comes off only after the privacy review is logged.
    else if (project.sensitive_data === true && prepared.payload.sensitive_data === false && !(await exists(tx, project.id, 'privacy_review_logged'))) problem = SENSITIVE_STAYS;
    // After the first send a buyer may have read the page: what it says changes only with a fresh yes of its own.
    else if (project.first_send_at !== null && changedPageFields(prepared.payload as OfferFields, project).length > 0) {
      const fresh = await tx`
        SELECT 1 FROM brain_events
        WHERE project_id = ${project.id} AND type = 'founder_yes' AND source = 'trusted' AND payload->>'gate' = ${OFFER_CHANGE_GATE}
          AND created_at >= ${new Date(now.getTime() - OFFER_CHANGE_MAX_AGE_MS)} AND created_at <= ${now} LIMIT 1`;
      if (fresh.length === 0) problem = NO_OFFER_CHANGE_YES;
    }
  } else if (e.type === 'send' && e.state === 'intended') {
    const facts = await sendFacts(tx, project.id, prepared.payload, now);
    problem = sendProblem(prepared.payload, facts);
    // `counts_as_first` is the brain's own word: a bot's value is dropped, and it is set only when the rule says so.
    const { counts_as_first: _dropped, ...rest } = prepared.payload;
    void _dropped;
    if (problem === null) return { ok: true, payload: rest.kind !== 'first' && countsAsFirst(rest, facts) ? { ...rest, counts_as_first: true } : rest };
  }
  return problem === null ? prepared : no(problem);
}
