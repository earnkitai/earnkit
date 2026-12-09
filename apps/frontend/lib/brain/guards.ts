/**
 * Brain v2.0: the rules an event must pass before `report` records it. The brain sees only what Chief reports, so
 * these rules decide what it records and what it refuses to record; each refusal is one short reason that names the
 * check that failed. The decisions are pure functions (`prepare`, `basisProblem`, `stageProblem`, `sendProblem`);
 * `guard` is the thin loader that reads the facts they need inside the report's transaction, under the project's lock.
 *
 * 1. Approvals are never untrusted: `founder_yes`, `gate_asked`, `list_mark`, `legal_review_logged`,
 *    `privacy_review_logged`, `offer_set`, `stage_change` and every side effect are refused with `source: untrusted`.
 * 2. Plain events are data: after the secret scrub the MCP route uses, every string longer than 500 characters is
 *    cut to 500 and the payload gets `truncated: true`, whatever the source. An event whose type reads as inbound
 *    text (`inbound_`, `reply_`, `dm_`, `message_`, `email_`, `comment_`, `mention_`, or ending `_received`) is
 *    stored with source `untrusted` whatever the bot said (`storedSource`).
 * 3. `founder_yes` carries `gate` (the GATE_NAME form) and `quote` (the founder's own words, 1 to 500 characters).
 * 4. Basis: a `post` or `refund_request` in state `intended` names `basis`, the id of a trusted `founder_yes` event
 *    of the same project whose gate is the action's own (`post`, `refund`), newer than 7 days. A yes for a stage
 *    move, or for any other gate, is never a basis. A `deploy` needs no yes; it is recorded once per key.
 * 10. `settings` carries at least one of `time_zone` (a zone `Intl` knows), `brief_time` (HH:MM), `usage_share_pct`
 *    (10 to 90) and `usage_reset_dow` (0 Sunday to 6 Saturday), and no other key. It is never untrusted, and it is
 *    recorded only when a trusted `founder_yes` for the gate `settings` exists from an earlier report, newer than 7
 *    days. report.ts writes the named columns only; a new time zone takes effect from the next day (day.ts).
 * 5. `stage_change` carries `to`. The move from intake to validate also needs the three intake checks reported done
 *    and the offer set. The gate of a move is named `<from>><to>`. It is recorded only when a trusted
 *    `founder_yes` for that gate exists from the time the project entered its stage. A project with
 *    `sensitive_data` moving to `build` also needs a `privacy_review_logged` event. A move out of `killed` is
 *    refused while the founder already has 3 live projects, and for a project that never reached validate.
 * 6. `send`: the founder's mark on a send is the day's batch tap, and nothing else. A `send` reported as a plain
 *    event is refused (`SEND_NEEDS_BATCH`); report.ts records a send as a draft and marks it done from the tap.
 *    `sendProblem` holds the checks that stay whatever the tap says: the legal review is logged, the person is not
 *    marked `skip`, and at most 25 first messages done in any 24 hours. A draft does not count toward the 25, and
 *    no setting moves the window. People are compared trimmed, lower-case, without a leading x.com or twitter.com address,
 *    a trailing slash or a leading @, and stored that way.
 * 7. `list_mark` carries `recipient` and `mark` (`go` or `skip`). Only `skip` is a rule: the latest mark counts.
 * 8. `payment_reported` (money.ts) carries a Stripe id to look up, or a stated amount and currency; it is never
 *    accepted as untrusted. Any other type is a plain record.
 * 9. `offer_set` carries the offer and seller fields (offer.ts). It is recorded only when a trusted `founder_yes`
 *    exists for the gate `first_offer` or `intake>validate`. A project in stage `killed` takes no offer. Once the
 *    project has its first send, a change to a field the terms page shows needs a `founder_yes` for the gate
 *    `offer_change` from the last 7 days.
 */
import type postgres from 'postgres';
import { scrubSecrets } from '../v5/secrets';
import { GATE_NAME } from './access';
import { UNTRUSTED_PAYMENT, readPayment } from './money';
import { KILLED_OFFER, NO_OFFER_CHANGE_YES, NO_OFFER_YES, OFFER_CHANGE_GATE, OFFER_CHANGE_MAX_AGE_MS, OFFER_GATES, PAGE_FIELDS, SENSITIVE_STAYS, changedPageFields, readOffer, type OfferFields } from './offer';
import { LIVE_MAX, STAGES, isStage, type Project, type Stage } from './projects';
import { isBriefTime, isZone } from './calendar';
import { INTAKE_CHECKS } from './orders';
import { SHARE_MAX, SHARE_MIN } from './usage';

export const EVENT_STATES = ['intended', 'done', 'failed'] as const;
export type EventState = (typeof EVENT_STATES)[number];
export const SOURCES = ['trusted', 'untrusted'] as const;
export type Source = (typeof SOURCES)[number];
/** Events that say a bot is about to act, or has acted, on the world. */
export const SIDE_EFFECT_TYPES = ['send', 'post', 'refund_request', 'deploy'] as const;
export const isSideEffect = (type: string): boolean => (SIDE_EFFECT_TYPES as readonly string[]).includes(type);
/** Events that record the founder's decision or a review: with the side effects, never accepted as untrusted. */
export const APPROVAL_TYPES: readonly string[] = [
  'founder_yes', 'gate_asked', 'list_mark', 'legal_review_logged', 'privacy_review_logged', 'offer_set', 'stage_change', 'settings',
];
/** A project stopped in intake has no checked offer to come back to. */
export const NEVER_VALIDATED = 'this project was stopped before it passed intake: start a new project with the idea';
export const CHANNELS = ['x_dm', 'x_reply', 'email', 'whatsapp', 'linkedin', 'other'] as const;
export const MARKS = ['go', 'skip'] as const;
export type MarkName = (typeof MARKS)[number];
export const SEND_KINDS = ['first', 'follow_up', 'reply'] as const;
export const EXCERPT_MAX = 500;
export const QUOTE_MAX = 500;
export const NOTE_MAX = 500;
export const PERSON_MAX = 200;
export const BASIS_MAX_AGE_MS = 7 * 24 * 3_600_000;
export const REVIEW_AFTER_MS = 30 * 24 * 3_600_000;
/** First messages done per project in any 24 hours, at most. */
export const FIRST_SENDS_PER_DAY = 25;

export const MOVES: Readonly<Record<Stage, readonly Stage[]>> = {
  intake: ['validate', 'killed'],
  validate: ['build', 'killed'],
  build: ['sell', 'killed'],
  sell: ['deliver', 'killed'],
  deliver: ['sell', 'validate', 'killed'],
  killed: ['validate'],
};
/** The name of the gate for a stage move, in checkin's GATE_NAME form. Pure. */
export const gateFor = (from: Stage, to: Stage): string => `${from}>${to}`;

export const UNTRUSTED_APPROVAL = 'an approval or a side effect cannot come from an untrusted source';
export const NO_LEGAL_REVIEW = 'no legal_review_logged event for this project: log the legal review first';
export const MARKED_SKIP = 'the recipient is marked skip on the buyer list';
/** A send is the founder's to mark: it is recorded from the day's batch, never as a plain event. */
export const SEND_NEEDS_BATCH = 'a send is recorded from the day\'s batch: report it as a draft, then report the founder\'s tap on the batch';
export const DAY_LIMIT = `the limit of ${FIRST_SENDS_PER_DAY} first messages in 24 hours for one project is reached`;
export const NO_CHANNEL = `send needs channel: one of ${CHANNELS.join(', ')}`;
export const INTAKE_NOT_DONE = 'intake>validate needs the three intake checks reported done and the offer set';
export const SETTINGS_FIELDS = ['time_zone', 'brief_time', 'usage_share_pct', 'usage_reset_dow'] as const;
export const NO_SETTINGS = `settings needs at least one of ${SETTINGS_FIELDS.join(', ')} in payload, and no other key`;
export const SETTINGS_GATE = 'settings';
export const NO_SETTINGS_YES = `no founder_yes for the gate "${SETTINGS_GATE}" from an earlier report in the last 7 days: report the founder's tap first, then report settings in the next report`;
export const NO_PRIVACY_REVIEW = 'this project holds sensitive data: report privacy_review_logged before the change to build';
/** v1.1 J: the stage moved on the founder's yes alone; the reply says what the playbook's exit asked for. */
export const NO_PAYMENT_WARNING = 'Warning: no verified payment yet. The playbook asks for proof before build.';
export const CUSTOMERS_FOR_DELIVER = 10;
export const fewPaymentsWarning = (n: number): string => `Warning: ${n} verified payments. The playbook asks for ${CUSTOMERS_FOR_DELIVER} customers, or the day 70 review, before deliver.`;
export const TOO_MANY_LIVE = `the founder already has ${LIVE_MAX} projects running, the most one account can run: stop one before this one starts again`;

/** What the rules read of an event (report.ts has already checked its shape and size). */
export type GuardEvent = { type: string; state: EventState; source: Source; channel?: string; basis?: string; payload: Record<string, unknown> };
type Payload = Record<string, unknown>;
/** Who reports the event. `owner`: an EarnKit owner account, which may name EarnKit in its offer (v1.1). */
export type By = { owner?: boolean };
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
  if (e.source === 'untrusted') {
    if (e.type === 'payment_reported') return no(UNTRUSTED_PAYMENT);
    if (APPROVAL_TYPES.includes(e.type) || isSideEffect(e.type)) return no(UNTRUSTED_APPROVAL);
    return { ok: true, payload: excerpt(e.payload).payload };
  }
  const p = e.payload;
  switch (e.type) {
    case 'founder_yes': {
      if (!isGate(p.gate)) return no('founder_yes needs payload.gate: the short name of the gate, like validate>build or batch');
      if (typeof p.quote !== 'string' || p.quote.trim() === '' || p.quote.length > QUOTE_MAX) return no(`founder_yes needs payload.quote: the founder's own words, 1 to ${QUOTE_MAX} characters`);
      return { ok: true, payload: p };
    }
    case 'gate_asked':
      return isGate(p.gate) ? { ok: true, payload: p } : no('gate_asked needs payload.gate: the short name of the gate, like validate>build');
    case 'list_mark': {
      const recipient = person(p.recipient);
      if (recipient === '') return no('list_mark needs payload.recipient');
      if (!(MARKS as readonly unknown[]).includes(p.mark)) return no(`list_mark needs payload.mark: one of ${MARKS.join(', ')}`);
      return { ok: true, payload: { ...p, recipient } };
    }
    case 'legal_review_logged':
    case 'privacy_review_logged':
      return shortNoteProblem(p.note) ? no(`payload.note is at most ${NOTE_MAX} characters`) : { ok: true, payload: p };
    case 'stage_change':
      return isStage(p.to) ? { ok: true, payload: p } : no(`stage_change needs payload.to: one of ${STAGES.join(', ')}`);
    case 'send': {
      if (e.state !== 'intended') return { ok: true, payload: p };
      // An optional field sent as null reads as not sent.
      const sent = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null && v !== undefined));
      if (!(CHANNELS as readonly unknown[]).includes(e.channel)) return no(NO_CHANNEL);
      const recipient = person(p.recipient);
      if (recipient === '') return no('send needs payload.recipient');
      const kind = sent.kind ?? 'first';
      if (!(SEND_KINDS as readonly unknown[]).includes(kind)) return no(`payload.kind is one of ${SEND_KINDS.join(', ')}`);
      return { ok: true, payload: { ...sent, recipient, kind } };
    }
    case 'settings': {
      const int = (v: unknown, min: number, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
      const out: Payload = {};
      // Each value is checked and copied by name: nothing else of the payload is kept.
      if (p.time_zone != null) { if (!isZone(p.time_zone)) return no('payload.time_zone is a time zone name, like Asia/Kolkata'); out.time_zone = p.time_zone; }
      if (p.brief_time != null) { if (!isBriefTime(p.brief_time)) return no('payload.brief_time is a time, like 09:30'); out.brief_time = p.brief_time; }
      if (p.usage_share_pct != null) { if (!int(p.usage_share_pct, SHARE_MIN, SHARE_MAX)) return no(`payload.usage_share_pct is a whole number from ${SHARE_MIN} to ${SHARE_MAX}`); out.usage_share_pct = p.usage_share_pct; }
      if (p.usage_reset_dow != null) { if (!int(p.usage_reset_dow, 0, 6)) return no('payload.usage_reset_dow is a whole number from 0 (Sunday) to 6 (Saturday)'); out.usage_reset_dow = p.usage_reset_dow; }
      if (Object.keys(out).length === 0 || Object.keys(p).some((k) => !(SETTINGS_FIELDS as readonly string[]).includes(k))) return no(NO_SETTINGS);
      return { ok: true, payload: out };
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

/** Whether an event needs a basis: a post or a refund request about to happen. A deploy needs none. Pure. */
export const needsBasis = (e: Pick<GuardEvent, 'type' | 'state'>): boolean => e.state === 'intended' && ['post', 'refund_request'].includes(e.type);

export type BasisRow = { type: string; source: string; gate: string | null; created_at: Date };
/** The gate a founder's yes must carry to be the basis of each side effect. */
export const BASIS_GATE: Readonly<Record<string, string>> = { post: 'post', refund_request: 'refund' };
const BASIS_WORDS: Readonly<Record<string, string>> = { post: 'post', refund_request: 'refund request' };
/** Why the event named as basis does not allow this side effect, or null. `row` is null when the project has no such event. Pure. */
export function basisProblem(type: string, basis: string | undefined, row: BasisRow | null, now: Date): string | null {
  if (basis === undefined) return `${type} needs basis: the id of the founder_yes event that allows it`;
  if (!row) return 'basis is not an event of this project';
  if (row.source !== 'trusted' || row.type !== 'founder_yes') return 'basis must be a trusted founder_yes event';
  if (row.gate !== BASIS_GATE[type]) return `the founder_yes named in basis is for another gate: a ${BASIS_WORDS[type]} needs a founder_yes whose gate is "${BASIS_GATE[type]}"`;
  return now.getTime() - row.created_at.getTime() > BASIS_MAX_AGE_MS ? 'the founder_yes named in basis is older than 7 days: ask the founder again' : null;
}

/**
 * Why a stage change is not recorded, or null. `yes`: a trusted `founder_yes` for the move's gate exists from the
 * time the project entered its stage. `privacyReviewed`: a `privacy_review_logged` event exists. Pure.
 */
export function stageProblem(project: { stage: Stage; sensitive_data: boolean }, to: Stage, facts: { yes: boolean; privacyReviewed: boolean; /** False when a killed project never entered validate. */ everValidated?: boolean }): string | null {
  const from = project.stage;
  if (!MOVES[from].includes(to)) return `a project in ${from} can move to ${MOVES[from].join(' or ')} only`;
  if (from === 'killed' && facts.everValidated === false) return NEVER_VALIDATED;
  const gate = gateFor(from, to);
  if (!facts.yes)
    return `no founder_yes for the gate "${gate}" since the project entered ${from}: ask the founder, report founder_yes with gate "${gate}" and their words, then report stage_change again`;
  if (to === 'build' && project.sensitive_data === true && !facts.privacyReviewed) return NO_PRIVACY_REVIEW;
  return null;
}

export type SendFacts = {
  legalReviewed: boolean;
  /** The latest list_mark of the recipient (`go` or `skip`), or null. */
  mark: string | null;
  /** First messages done for the project in the last 24 hours. */
  firstToday: number;
  /** Whether the project already has a done send to the recipient. */
  sentBefore: boolean;
};
/** Whether a send counts toward the day's first messages: a first message, or a follow-up or reply to a person never sent to. Pure. */
export const countsAsFirst = (payload: Payload, f: Pick<SendFacts, 'sentBefore'>): boolean => payload.kind === 'first' || !f.sentBefore;
/**
 * Why a send is not recorded whatever the founder's tap says, or null: no legal review, a person marked skip, or the
 * day's cap. `payload` is the prepared one. Pure.
 */
export function sendProblem(payload: Payload, f: SendFacts): string | null {
  if (!f.legalReviewed) return NO_LEGAL_REVIEW;
  if (f.mark === 'skip') return MARKED_SKIP;
  if (countsAsFirst(payload, f) && f.firstToday >= FIRST_SENDS_PER_DAY) return DAY_LIMIT;
  return null;
}

type Tx = postgres.TransactionSql;
const exists = async (tx: Tx, projectId: string, type: string): Promise<boolean> =>
  (await tx`SELECT 1 FROM brain_events WHERE project_id = ${projectId} AND type = ${type} AND source = 'trusted' LIMIT 1`).length > 0;

/** The facts `sendProblem` reads, for a prepared send payload. Reads only. */
export async function sendFacts(tx: Tx, projectId: string, payload: Payload, now: Date): Promise<SendFacts> {
  const [mark] = await tx<{ mark: string | null }[]>`
    SELECT payload->>'mark' AS mark FROM brain_events
    WHERE project_id = ${projectId} AND type = 'list_mark' AND source = 'trusted' AND payload->>'recipient' = ${String(payload.recipient)}
    ORDER BY id DESC LIMIT 1`;
  // A rolling window on the time the brain stamped, in UTC: no setting moves it.
  const [done] = await tx<{ c: number }[]>`
    SELECT count(*)::int AS c FROM brain_events
    WHERE project_id = ${projectId} AND type = 'send' AND state = 'done'
      AND (COALESCE(payload->>'kind', 'first') = 'first' OR payload->'counts_as_first' = 'true'::jsonb)
      AND payload->>'done_at' > ${new Date(now.getTime() - 24 * 3_600_000).toISOString()}`;
  const before = await tx`
    SELECT 1 FROM brain_events
    WHERE project_id = ${projectId} AND type = 'send' AND state = 'done' AND payload->>'recipient' = ${String(payload.recipient)} LIMIT 1`;
  return { legalReviewed: await exists(tx, projectId, 'legal_review_logged'), mark: mark?.mark ?? null, firstToday: done.c, sentBefore: before.length > 0 };
}

/** What the rules read of the project: its stage and marks, and (for `offer_set`) its first send and the page's fields as stored. */
export type GuardProject = { id: string; builder_id: number; stage: Stage; stage_entered_at: Date; sensitive_data: boolean } & Pick<Project, 'first_send_at' | 'product_name' | 'promise' | 'price_cents' | 'currency' | (typeof PAGE_FIELDS)[number]>;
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
    problem = stageProblem(project, to, { yes: yes.length > 0, privacyReviewed: await exists(tx, project.id, 'privacy_review_logged'), everValidated: project.stage !== 'killed' || (await tx`SELECT 1 FROM brain_events WHERE project_id = ${project.id} AND type = 'stage_change' AND payload->>'to' = 'validate' LIMIT 1`).length > 0 });
    if (problem === null && project.stage === 'intake' && to === 'validate') {
      const [checks] = await tx<{ c: number }[]>`
        SELECT count(DISTINCT step_id)::int AS c FROM brain_runs
        WHERE project_id = ${project.id} AND step_id IN ${tx([...INTAKE_CHECKS])} AND status = 'done' AND COALESCE(outcome, 'done') <> 'blocked'`;
      const offerSet = project.product_name !== null && project.promise !== null && project.price_cents !== null && project.currency !== null;
      if (checks.c < INTAKE_CHECKS.length || !offerSet) problem = INTAKE_NOT_DONE;
    }
    // A project that leaves `killed` is live again: the cap a new project meets (the founder's row is locked).
    if (problem === null && project.stage === 'killed') {
      const [live] = await tx<{ c: number }[]>`SELECT count(*)::int AS c FROM brain_projects WHERE builder_id = ${project.builder_id} AND stage <> 'killed'`;
      if (live.c >= LIVE_MAX) problem = TOO_MANY_LIVE;
    }
  } else if (e.type === 'settings') {
    const yes = await tx`
      SELECT 1 FROM brain_events
      WHERE project_id = ${project.id} AND type = 'founder_yes' AND source = 'trusted' AND payload->>'gate' = ${SETTINGS_GATE}
        AND created_at < ${now} AND created_at >= ${new Date(now.getTime() - BASIS_MAX_AGE_MS)} LIMIT 1`;
    if (yes.length === 0) problem = NO_SETTINGS_YES;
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
  }
  return problem === null ? prepared : no(problem);
}
