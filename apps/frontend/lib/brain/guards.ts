/**
 * Brain v2.0: the rules an event must pass before `report` records it. The brain sees only what Chief reports, so
 * these rules decide what it records and what it refuses to record; each refusal is one short reason that names the
 * check that failed. The decisions are pure functions (`prepare`, `stageProblem`, `sendProblem`); `guard` is the thin
 * loader that reads the facts they need inside the report's transaction, under the project's lock.
 *
 * 1. Approvals are never untrusted: a tap, `list_mark`, `legal_review_logged`, `privacy_review_logged`, `offer_set`,
 *    `stage_change` and `deploy` are refused with `source: untrusted`.
 * 2. Plain events are data: after the secret scrub the MCP route uses, every string longer than 500 characters is
 *    cut to 500 and the payload gets `truncated: true`, whatever the source. An event whose type reads as inbound
 *    text (`inbound_`, `reply_`, `dm_`, `message_`, `email_`, `comment_`, `mention_`, or ending `_received`) is
 *    stored with source `untrusted` whatever the bot said (`storedSource`).
 * 3. The founder's yes (`findYes`, one rule for every gate). A yes is a tap: `gate` and `quote`, stored by report.ts
 *    only after a `day` reply in the project's current stage. It allows a thing only in a LATER report than the one
 *    that stored it, only in the stage it was given in, and only once: the thing it allowed stamps it `used_by`.
 *    The gates: a stage move `<from>><to>` (kill and revive included), `first_offer`, `offer_change`, `legal_review`.
 * 4. `stage_change` carries `to`. Intake to validate also needs the exit met: the three checks reported done and the
 *    offer set. A project with `sensitive_data` moving to `build` needs a `privacy_review_logged` event. A move out
 *    of `killed` is refused while the founder already has 3 live projects, and for a project never validated.
 * 5. A send is a draft and then the founder's tap on the day's batch (report.ts); it is never an event.
 *    `sendProblem` holds the checks that stay whatever the tap says: the legal review is logged, the person is not
 *    marked skip, at most 25 first messages and 10 follow-ups done in any 24 hours across all of the founder's
 *    projects, and one follow-up per person ever. A draft does not count toward the 24 hour limits.
 * 6. People are compared and stored in one form (`person`).
 * 7. `list_mark` carries `recipient` and `mark` (`go` or `skip`). Only `skip` is a rule, and it is final: a `go` for
 *    a person marked skip is refused.
 * 8. `payment_reported` (money.ts) carries a Stripe id to look up; it is never accepted as untrusted.
 * 9. `offer_set` carries the offer and seller fields (offer.ts). Before the first send it needs a yes for
 *    `first_offer` given in the current stage (not used up: an offer is reported in parts). After the first send any
 *    change needs a yes for `offer_change` from the last 7 days, and uses it up. A killed project takes no offer.
 * 10. `legal_review_logged` needs a yes for `legal_review`. Any other type is a plain record.
 */
import type postgres from 'postgres';
import { scrubSecrets } from '../v5/secrets';
import { GATE_NAME } from './access';
import { UNTRUSTED_PAYMENT, readPayment } from './money';
import { KILLED_OFFER, NO_OFFER_CHANGE_YES, NO_OFFER_YES, OFFER_CHANGE_GATE, OFFER_CHANGE_MAX_AGE_MS, OFFER_GATES, SENSITIVE_STAYS, readOffer } from './offer';
import { LIVE_MAX, STAGES, isStage, type Project, type Stage } from './projects';

export const EVENT_STATES = ['intended', 'done', 'failed'] as const;
export type EventState = (typeof EVENT_STATES)[number];
export const SOURCES = ['trusted', 'untrusted'] as const;
export type Source = (typeof SOURCES)[number];
/** Events that say a bot is about to act, or has acted, on the world. */
export const SIDE_EFFECT_TYPES = ['deploy'] as const;
export const isSideEffect = (type: string): boolean => (SIDE_EFFECT_TYPES as readonly string[]).includes(type);
/** Events that record the founder's decision or a review: with the side effects, never accepted as untrusted. */
export const APPROVAL_TYPES: readonly string[] = [
  'founder_yes', 'send', 'list_mark', 'legal_review_logged', 'privacy_review_logged', 'offer_set', 'stage_change',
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
export const PERSON_MAX = 100;
export const REVIEW_AFTER_MS = 30 * 24 * 3_600_000;
/** First messages done in any 24 hours across all of a founder's projects, at most. */
export const FIRST_SENDS_PER_DAY = 25;
/** Follow-ups done in any 24 hours across all of a founder's projects, at most. */
export const FOLLOW_UPS_PER_DAY = 10;

export const MOVES: Readonly<Record<Stage, readonly Stage[]>> = {
  intake: ['validate', 'killed'],
  validate: ['build', 'killed'],
  build: ['sell', 'killed'],
  sell: ['deliver', 'killed'],
  deliver: ['sell', 'validate', 'killed'],
  killed: ['validate'],
};
/** The name of the gate for a stage move, in GATE_NAME form. Pure. */
export const gateFor = (from: Stage, to: Stage): string => `${from}>${to}`;

export const UNTRUSTED_APPROVAL = 'an approval or a side effect cannot come from an untrusted source';
export const NO_LEGAL_REVIEW = 'no legal_review_logged event for this project: log the legal review first';
export const MARKED_SKIP = 'the recipient is marked skip on the buyer list';
/** A send is the founder's to mark: it is recorded from the day's batch, never as a plain event. */
export const SEND_NEEDS_BATCH = 'a send is recorded from the day\'s batch: report it as a draft, then report the founder\'s tap on the batch';
export const DAY_LIMIT = `the limit of ${FIRST_SENDS_PER_DAY} first messages in 24 hours is reached`;
export const FOLLOW_LIMIT = `the limit of ${FOLLOW_UPS_PER_DAY} follow-ups in 24 hours is reached`;
export const ONE_FOLLOW_UP = 'this person already has a follow-up: one per person';
export const SKIP_IS_FINAL = 'this person is marked skip: skip is final';
export const BAD_PERSON = `person: one handle, profile address or email, no spaces, at most ${PERSON_MAX} characters`;
export const LEGAL_GATE = 'legal_review';
export const ONE_MOVE = 'one stage change in a report';
/** Why a thing that needs the founder's yes is not recorded. */
export const noYes = (gate: string): string => `no unused founder yes for the gate "${gate}" from an earlier report in this stage: report the tap, then report this in the next report`;
export const NO_CHANNEL = `send needs channel: one of ${CHANNELS.join(', ')}`;
export const INTAKE_NOT_DONE = 'intake>validate needs the three intake checks reported done and the offer set';
export const NO_PRIVACY_REVIEW = 'this project holds sensitive data: report privacy_review_logged before the change to build';
export const TOO_MANY_LIVE = `the founder already has ${LIVE_MAX} projects running, the most one account can run: stop one before this one starts again`;

/** What the rules read of an event (report.ts has already checked its shape and size). */
export type GuardEvent = { type: string; state: EventState; source: Source; channel?: string; payload: Record<string, unknown> };
type Payload = Record<string, unknown>;
/** Who reports the event. `owner`: an EarnKit owner account, which may name EarnKit in its offer (v1.1). */
export type By = { owner?: boolean };
/** `yes`: the id of the founder's yes the event uses up, for report.ts to stamp. */
export type Prepared = { ok: true; payload: Payload; yes?: string } | { ok: false; reason: string };
const no = (reason: string): Prepared => ({ ok: false, reason });

/**
 * A person in the one form they are compared and stored in: the address out of `Name <address>`, lower-case, without
 * `mailto:`, a scheme, `www.` or `mobile.`, a query string or fragment, a trailing slash, a leading `x.com/` or
 * `twitter.com/`, or a leading @. '' for anything else: no string, spaces inside, or more than PERSON_MAX. Pure.
 */
export function person(v: unknown): string {
  if (typeof v !== 'string') return '';
  const inner = /<([^<>]+)>\s*$/.exec(v.trim());
  const s = (inner ? inner[1] : v).trim().toLowerCase()
    .replace(/^mailto:/, '').replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^(www|mobile)\./, '')
    .replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/^(x|twitter)\.com\//, '').replace(/^@+/, '');
  return s === '' || /\s/.test(s) || s.length > PERSON_MAX ? '' : s;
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
    case 'list_mark': {
      const recipient = person(p.recipient);
      if (recipient === '') return no(`list_mark needs payload.recipient. ${BAD_PERSON}`);
      if (!(MARKS as readonly unknown[]).includes(p.mark)) return no(`list_mark needs payload.mark: one of ${MARKS.join(', ')}`);
      return { ok: true, payload: { ...p, recipient } };
    }
    case 'legal_review_logged':
    case 'privacy_review_logged':
      return shortNoteProblem(p.note) ? no(`payload.note is at most ${NOTE_MAX} characters`) : { ok: true, payload: p };
    case 'stage_change':
      return isStage(p.to) ? { ok: true, payload: p } : no(`stage_change needs payload.to: one of ${STAGES.join(', ')}`);
    case 'send': {
      // A draft: report.ts stores it as a send in state `intended`.
      if (!(CHANNELS as readonly unknown[]).includes(e.channel)) return no(NO_CHANNEL);
      const recipient = person(p.recipient);
      if (recipient === '') return no(BAD_PERSON);
      if (!(SEND_KINDS as readonly unknown[]).includes(p.kind)) return no(`kind is one of ${SEND_KINDS.join(', ')}`);
      return { ok: true, payload: { recipient, kind: p.kind } };
    }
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

/**
 * Why a stage change is not recorded, or null. `yes`: `findYes` found one for the move's gate. `privacyReviewed`: a `privacy_review_logged` event exists. Pure.
 */
export function stageProblem(project: { stage: Stage; sensitive_data: boolean }, to: Stage, facts: { yes: boolean; privacyReviewed: boolean; /** False when a killed project never entered validate. */ everValidated?: boolean }): string | null {
  const from = project.stage;
  if (!MOVES[from].includes(to)) return `a project in ${from} can move to ${MOVES[from].join(' or ')} only`;
  if (from === 'killed' && facts.everValidated === false) return NEVER_VALIDATED;
  const gate = gateFor(from, to);
  if (!facts.yes) return noYes(gate);
  if (to === 'build' && project.sensitive_data === true && !facts.privacyReviewed) return NO_PRIVACY_REVIEW;
  return null;
}

export type SendFacts = {
  legalReviewed: boolean;
  /** The person has a skip mark in any of the founder's projects. */
  skipped: boolean;
  /** First messages done in the last 24 hours, across the founder's projects. */
  firstToday: number;
  /** Follow-ups done in the last 24 hours, across the founder's projects. */
  followToday: number;
  /** Whether the project already has a done send to the recipient. */
  sentBefore: boolean;
  /** Whether the project already holds another follow-up to the recipient, drafted or sent. */
  followedUp: boolean;
};
/** Whether a send counts toward the day's first messages: a first message, or a follow-up or reply to a person never sent to. Pure. */
export const countsAsFirst = (payload: Payload, f: Pick<SendFacts, 'sentBefore'>): boolean => payload.kind === 'first' || !f.sentBefore;
/**
 * Why a send is not recorded whatever the founder's tap says, or null: no legal review, a person marked skip, a
 * second follow-up, or a 24 hour limit. `payload` is the prepared one. Pure.
 */
export function sendProblem(payload: Payload, f: SendFacts): string | null {
  if (!f.legalReviewed) return NO_LEGAL_REVIEW;
  if (f.skipped) return MARKED_SKIP;
  if (payload.kind === 'follow_up' && f.followedUp) return ONE_FOLLOW_UP;
  if (payload.kind === 'follow_up' && f.followToday >= FOLLOW_UPS_PER_DAY) return FOLLOW_LIMIT;
  if (countsAsFirst(payload, f) && f.firstToday >= FIRST_SENDS_PER_DAY) return DAY_LIMIT;
  return null;
}

type Tx = postgres.TransactionSql;
const exists = async (tx: Tx, projectId: string, type: string): Promise<boolean> =>
  (await tx`SELECT 1 FROM brain_events WHERE project_id = ${projectId} AND type = ${type} AND source = 'trusted' LIMIT 1`).length > 0;
/**
 * The people the founder marked skip, in any of the founder's projects: a skip holds for the person. Each stored
 * value is read through `person`, so a mark stored in an older form still matches. Reads only.
 */
export async function skippedPeople(tx: Tx, builderId: number): Promise<Set<string>> {
  const rows = await tx<{ who: string | null }[]>`
    SELECT DISTINCT e.payload->>'recipient' AS who FROM brain_events e JOIN brain_projects p ON p.id = e.project_id
    WHERE p.builder_id = ${builderId} AND e.type = 'list_mark' AND e.source = 'trusted' AND e.payload->>'mark' = 'skip'`;
  return new Set(rows.map((r) => person(r.who)).filter((w) => w !== ''));
}

/**
 * The facts `sendProblem` reads, for a prepared send payload. `self` is the send's own row, when it has one. The 24
 * hour counts are over every project of the founder, on the time the brain stamped: no setting moves them. Reads only.
 */
export async function sendFacts(tx: Tx, project: { id: string; builder_id: number }, payload: Payload, now: Date, self: string | null = null): Promise<SendFacts> {
  const who = String(payload.recipient);
  const [done] = await tx<{ first: number; follow: number }[]>`
    SELECT (count(*) FILTER (WHERE COALESCE(e.payload->>'kind', 'first') = 'first' OR e.payload->'counts_as_first' = 'true'::jsonb))::int AS first,
           (count(*) FILTER (WHERE e.payload->>'kind' = 'follow_up'))::int AS follow
    FROM brain_events e JOIN brain_projects p ON p.id = e.project_id
    WHERE p.builder_id = ${project.builder_id} AND e.type = 'send' AND e.state = 'done'
      AND e.payload->>'done_at' > ${new Date(now.getTime() - 24 * 3_600_000).toISOString()}`;
  // Matched in code through `person`: a row stored in an older form is the same person.
  const sends = (await tx<{ id: string; state: string; kind: string | null; who: string | null }[]>`
    SELECT id, state, payload->>'kind' AS kind, payload->>'recipient' AS who FROM brain_events
    WHERE project_id = ${project.id} AND type = 'send' AND state <> 'failed'`).filter((r) => person(r.who) === who);
  return {
    legalReviewed: await exists(tx, project.id, 'legal_review_logged'),
    skipped: (await skippedPeople(tx, project.builder_id)).has(who),
    firstToday: done.first,
    followToday: done.follow,
    sentBefore: sends.some((r) => r.state === 'done'),
    followedUp: sends.some((r) => r.kind === 'follow_up' && String(r.id) !== String(self)),
  };
}

/**
 * The founder's yes that allows a thing now, or null: a tap for one of `gates`, stored by an earlier report call than
 * this one (`call` names this one), in the project's current stage, not used yet. report.ts stores a tap only after a
 * `day` reply in that stage. Reads only: the caller stamps the yes `used_by` when the thing is stored.
 */
export async function findYes(tx: Tx, project: { id: string; stage_entered_at: Date }, gates: readonly string[], now: Date, call: string, maxAgeMs?: number): Promise<string | null> {
  const [row] = await tx<{ id: string }[]>`
    SELECT id FROM brain_events
    WHERE project_id = ${project.id} AND type = 'founder_yes' AND source = 'trusted' AND payload->>'gate' IN ${tx([...gates])}
      AND payload ? 'call' AND payload->>'call' <> ${call} AND NOT (payload ? 'used_by')
      AND created_at < ${now} AND created_at >= ${project.stage_entered_at}
      ${maxAgeMs === undefined ? tx`` : tx`AND created_at >= ${new Date(now.getTime() - maxAgeMs)}`}
    ORDER BY id LIMIT 1`;
  return row ? String(row.id) : null;
}

/** What the rules read of the project. */
export type GuardProject = Project;
/** What report.ts knows of the call: its own name, and whether the stage's exit is met (orders.ts `exitMet`). */
export type GuardCall = { call: string; exitMet?: boolean };
/**
 * Whether a new event may be recorded, and its payload as stored. Reads the facts the rules need on the report's
 * transaction; writes nothing. Call it for an event about to be inserted, not for a repeat of a recorded key.
 */
export async function guard(tx: Tx, project: GuardProject, e: GuardEvent, now: Date, by: By, c: GuardCall): Promise<Prepared> {
  const prepared = prepare(e, by);
  if (!prepared.ok) return prepared;
  const yes = (gates: readonly string[], maxAgeMs?: number) => findYes(tx, project, gates, now, c.call, maxAgeMs);
  if (e.type === 'stage_change') {
    const to = prepared.payload.to as Stage;
    const id = MOVES[project.stage].includes(to) ? await yes([gateFor(project.stage, to)]) : null;
    let problem = stageProblem(project, to, { yes: id !== null, privacyReviewed: await exists(tx, project.id, 'privacy_review_logged'), everValidated: project.stage !== 'killed' || (await tx`SELECT 1 FROM brain_events WHERE project_id = ${project.id} AND type = 'stage_change' AND payload->>'to' = 'validate' LIMIT 1`).length > 0 });
    if (problem === null && project.stage === 'intake' && to === 'validate' && c.exitMet !== true) problem = INTAKE_NOT_DONE;
    // A project that leaves `killed` is live again: the cap a new project meets (the founder's row is locked).
    if (problem === null && project.stage === 'killed') {
      const [live] = await tx<{ c: number }[]>`SELECT count(*)::int AS c FROM brain_projects WHERE builder_id = ${project.builder_id} AND stage <> 'killed'`;
      if (live.c >= LIVE_MAX) problem = TOO_MANY_LIVE;
    }
    return problem === null ? { ...prepared, yes: id! } : no(problem);
  }
  if (e.type === 'legal_review_logged') {
    const id = await yes([LEGAL_GATE]);
    return id === null ? no(noYes(LEGAL_GATE)) : { ...prepared, yes: id };
  }
  if (e.type === 'list_mark' && prepared.payload.mark === 'go' && (await skippedPeople(tx, project.builder_id)).has(String(prepared.payload.recipient))) return no(SKIP_IS_FINAL);
  if (e.type === 'offer_set') {
    if (project.stage === 'killed') return no(KILLED_OFFER);
    // Once a project holds sensitive data, the mark comes off only after the privacy review is logged.
    if (project.sensitive_data === true && prepared.payload.sensitive_data === false && !(await exists(tx, project.id, 'privacy_review_logged'))) return no(SENSITIVE_STAYS);
    // Before the first send the first-offer yes covers the offer, reported in parts. After it a buyer may have read
    // the page: each change needs a fresh yes of its own.
    if (project.first_send_at === null) return (await yes(OFFER_GATES)) === null ? no(NO_OFFER_YES) : prepared;
    // A report that repeats what is stored changes nothing and needs no yes.
    const stored = { ...project, customer: (project.first_offer as { customer?: unknown } | null)?.customer } as Record<string, unknown>;
    if (Object.entries(prepared.payload).every(([k, v]) => v === undefined || v === stored[k])) return prepared;
    const id = await yes([OFFER_CHANGE_GATE], OFFER_CHANGE_MAX_AGE_MS);
    return id === null ? no(NO_OFFER_CHANGE_YES) : { ...prepared, yes: id };
  }
  return prepared;
}
