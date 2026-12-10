/**
 * Brain v2.0: `report`. One call carries what happened on the day: a result for each order, the drafts (the day's
 * batch), the founder's taps and any other event. Only Chief calls it. A normal day sends it twice: once with the
 * results and the drafts, once with the taps after the founder answers.
 *
 * Everything is decided in one transaction under the locks every brain write takes (the founder's row, then the
 * project's), so two reports for one project run one after the other and a key is never written twice.
 *
 * A report is always for the latest served day. A project with no day served takes no report: call `day` first.
 * `key` (optional, 1 to 200 characters) names the report itself: a second report with the same key gets the first
 * reply with `already_reported: true` and nothing at all is written. `usage_pct` is stored as the day's `usage_end`,
 * only while that day is still today's date.
 *
 * The parts are taken in this order: taps, results, events, people, drafts. So a draft is never tapped in the call that
 * drafts it. A tap never allows anything in the call that carries it: a yes counts from the next report (guards.ts
 * `findYes`), once.
 * - A result (`order`, `outcome`: done, blocked or failed, `note`) is one row in `brain_runs` per order per day. The
 *   order must be one the day issued. A second result replaces a blocked or failed one and never a done one.
 * - A draft (`key`, `person`, `channel`, `kind`: first, follow_up or reply; no text) becomes a `send` event in state
 *   `intended` that carries the day's date, and adds to the day's `drafts`. It is taken before the day's batch is
 *   tapped, when the day issued a Sell order for that kind, the legal review is logged, the person is not skipped,
 *   has no other follow-up, and the batch is within 15 first messages and 10 others, carried drafts counted in. A
 *   first message is taken for a person suggested or approved, once; a follow-up and a reply only for a person who
 *   was sent a message. The batch tap records a first message as sent only for a person approved in an earlier report.
 * - A person (`people`: person, channel, source, known, why) is Growth's suggestion for the list (people.ts): taken
 *   when the day issued the people order, within its `max`.
 * - A tap is the founder's answer: `gate` and `quote` (his words), stored as a `founder_yes`. It is taken only after
 *   a `day` reply in the project's current stage. A tap from an untrusted source is refused. The gate `batch` also
 *   carries `sent` and `skipped`: keys of drafts of the latest day or of the batch carried into it. A sent key moves
 *   to `done` with `done_at`; a skipped key moves to `failed`. A key with no such draft is rejected and the rest
 *   stand. A person marked skip, a second follow-up and the 24 hour limits are refused whatever the tap says. A tap
 *   that names a draft of the batch closes the batch (`batch_tapped_at`); with one key sent `batch_sent_at` is set.
 *   The gate `people` carries `approved` (people, by name) and `skipped` (people): people.ts `tapPeople`.
 *
 * The reply is thin: counts of what was stored, each rejection once with the places it applies to, whether the batch
 * needs its yes, the streak, and `come_back_at` once nothing more is owed that day. Events answer one result each,
 * only when the report carried events.
 *
 * Events (at most 50, each payload at most 8,000 bytes):
 * - `deploy` must carry `idempotency_key` and `state`. `intended` with a new key is stored; `done` or `failed` moves
 *   the `intended` row to that state. With no `intended` row it is rejected.
 * - Any other event is stored with state `done`. With a key, a second one with the same key is a duplicate.
 * - Some types are never events (`NOT_EVENTS`): a send is a draft, a founder's yes is a tap, and the rest are not
 *   part of v2.0 or are the brain's own.
 * - `payment_reported` carries a `stripe_id`, looked up in Stripe before the transaction starts (money.ts), so no
 *   lock is held across the network, and only after the whole call is known to be one that will be taken. Only a
 *   payment tagged for the project in Stripe is verified. At most 5 lookups in one report, and none after the first
 *   answer that says Stripe could not be reached.
 * - `person_status` (person, status: replied, call or paid) moves a person of the list forward (people.ts
 *   `setStatus`). paid carries the `stripe_id` of a verified payment already on the project.
 * - `source_unreadable` (source) takes a source out of the people order until the operator clears it.
 * - Before a new event is stored it must pass the rules in guards.ts. A stored `stage_change` moves the project to
 *   its new stage at the report's time; a report takes one. A stored `offer_set` writes its fields to the project.
 * One rejected part undoes nothing else.
 */
import { randomBytes } from 'node:crypto';
import type postgres from 'postgres';
import { z } from 'zod';
import { inTx, sql, type Db } from '../v5/db';
import { tooDeep } from '../v5/secrets';
import { comeBackAt, dayOf, daysBetween } from './calendar';
import { DAY_COLUMNS, USAGE_LINE, clockOf, loadFacts, readMoney, streakOf, type DayRow } from './day';
import { CONTENT_ORDER, FIRST_MAX, GRANTS_ORDER, NEXT_STAGE, OTHER_MAX, PEOPLE_ORDER, SUGGEST_PER_DAY, exitMet, exitWarning } from './orders';
import { ONE_SOURCE, PEOPLE_GATE, draftProblem, markDrafted, markSent, personRow, sentProblem, setStatus, sourceOff, suggest, suggestedHeld, tapPeople } from './people';
import { KILLED_MATERIAL, LINK_USED, MATERIALS, MATERIAL_STATE, NO_KIT, kitMissing, type MaterialKind, type Materials } from './materials';
import { ONE_APPLICATION, appliedPrograms, applicationProblem, closedProblem } from './grants';
import { readUsage } from './usage';
import { inputDetail } from '../v5/tool-input';
import { badInput, lockedProject, optionalText, signInRefusal, type BrainContext, type BrainRefusal } from './access';
import { APPLICATION, APPLICATIONS_MAX, COMMENTS_MAX, POSTS_MAX, isSalesKind, preparedOn, EVENT_STATES, MARKED_SKIP, REPLIES_PER_DAY, REPLY_LIMIT, NO_LEGAL_REVIEW, ONE_FOLLOW_UP, ONE_MOVE, REVIEW_AFTER_MS, SEND_KINDS, SEND_NEEDS_BATCH, BAD_PERSON, SIDE_EFFECT_TYPES, SOURCES, excerpt, guard, isSideEffect, person, prepare, sendFacts, sendProblem, storedSource, type EventState, type GuardEvent, type Source } from './guards';
import { ALREADY_RECORDED_PAYMENT, STRIPE_UNREACHABLE, keyNames, recordPayment, verifyPayment, type MoneyFacts, type PaymentClaim, type Verification } from './money';
import { changedPageFields, offerLine, offerStatus, type OfferFields, type OfferStatus } from './offer';
import type { ReadOptions } from './stripe-read';
import { isOwnerGithubId, resolveProject, type Project, type Stage } from './projects';
import { KILLED_RECORD, NOT_SHOWN, NO_RECORD, RECORD_GATE, SHOWN_DAYS, SHOWN_LONG_AGO, WRONG_VERSION, confirmedOf, proposedOf, recId, recordConfirmedLine, sameRec, type Rec, type RecordKept } from './record';

export { EVENT_STATES, SIDE_EFFECT_TYPES, SOURCES, isSideEffect, type EventState, type Source };
export const YES_IS_A_TAP = "the founder's yes is reported in taps, with gate and quote";
export const NOT_IN_V2 = 'this is not recorded in v2.0';
const OWN = "this is the brain's own event type";
export const POST_IS_A_DRAFT = 'a post, a comment and an application are drafts: report each with its kind, then the founder\'s tap on the batch';
export const SKIP_IS_A_TAP = 'a skip is a tap for the gate people, with skipped';
/** Types that are never an event, and the one line each gets. */
export const NOT_EVENTS: Readonly<Record<string, string>> = {
  send: SEND_NEEDS_BATCH, send_dm: SEND_NEEDS_BATCH, founder_yes: YES_IS_A_TAP,
  list_mark: SKIP_IS_A_TAP, post: POST_IS_A_DRAFT, comment: POST_IS_A_DRAFT, application: POST_IS_A_DRAFT, refund_request: NOT_IN_V2, settings: NOT_IN_V2, gate_asked: NOT_IN_V2, report: OWN, day: OWN, record_confirmed: OWN,
};
export const EVENT_TYPE = /^[a-z][a-z0-9_]{1,39}$/;
export const EVENTS_MAX = 50;
export const PAYLOAD_MAX_BYTES = 8_000;
export const PAYLOAD_MAX_DEPTH = 8;
export const KEY_MAX = 200;
/** Payments with a Stripe id looked up for one report, at most: each is up to six reads. */
export const PAYMENT_LOOKUPS_MAX = 5;
export const TOO_MANY_PAYMENTS = `at most ${PAYMENT_LOOKUPS_MAX} payments with a stripe_id in one report: report the rest in another`;

export const ALREADY_RECORDED = 'already recorded; do not act again';
export const INTENDED_FIRST = 'report intended first';
export const NOTHING_TO_REPORT_LINE = 'That report says nothing: send results, drafts, people, taps or events.';
export const RESULTS_MAX = 20;
export const DRAFTS_MAX = 40;
export const OUTCOMES = ['done', 'blocked', 'failed'] as const;
export const NOT_SERVED = 'no day was served for this project: call day first';
export const DAY_FIRST = 'no day reply since the project entered this stage: call day, ask the founder, then report the tap';
export const USAGE_NOT_STORED = 'usage_pct was not stored: the latest day is over. Call day first.';
export const NOT_ISSUED = 'the day did not issue this order';
export const DONE_STAYS = 'this order already has a done result';
export const BATCH_CLOSED = "the day's batch has its tap: new drafts go in the next day's batch";
export const NO_SELL_ORDER = 'the day issued no order for this kind of message';
export const TAPS_MAX = 10;
export const NO_DRAFT = 'no draft with this key in the batch';
export const KEYS_NEED_BATCH = 'sent goes with the gate batch, approved with the gate people, skipped with either';
export const PEOPLE_NEED_NAMES = 'the gate people needs approved or skipped: the people, by name';
export const firstMaxLine = `the batch already holds ${FIRST_MAX} first messages`;
export const otherMaxLine = `the batch already holds ${OTHER_MAX} follow-ups and replies`;
export const postMaxLine = `the batch already holds ${POSTS_MAX} post`;
export const commentMaxLine = `the batch already holds ${COMMENTS_MAX} comments`;
export const applicationMaxLine = `the batch already holds ${APPLICATIONS_MAX} applications`;
const PREPARED_CAPS: Record<string, { max: number; line: string }> = {
  post: { max: POSTS_MAX, line: postMaxLine }, comment: { max: COMMENTS_MAX, line: commentMaxLine }, [APPLICATION]: { max: APPLICATIONS_MAX, line: applicationMaxLine },
};

/** NUL, or half of a surrogate pair on its own: text Postgres jsonb refuses. */
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** Whether any string or key in a value could not be stored as jsonb. Pure; call it on values no deeper than `tooDeep` allows. */
export function unstorable(value: unknown): boolean {
  if (typeof value === 'string') return UNSTORABLE.test(value);
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(unstorable);
  return Object.entries(value).some(([k, v]) => UNSTORABLE.test(k) || unstorable(v));
}
const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');

const optional = <T extends z.ZodType>(t: T) => t.nullish().transform((v) => v ?? undefined);
/** An optional key: null, or text that is empty or only spaces, reads as not sent. */
const optionalId = <T extends z.ZodType>(t: T) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), t.nullish()).transform((v) => v ?? undefined);

const keyText = z.string().min(1).max(KEY_MAX).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored');
export const ReportInput = z
  .object({
    project: optionalText,
    key: optionalId(keyText),
    usage_pct: z.unknown().optional(),
    results: optional(z.array(z.unknown()).max(RESULTS_MAX)),
    drafts: optional(z.array(z.unknown()).max(DRAFTS_MAX)),
    people: optional(z.array(z.unknown()).max(SUGGEST_PER_DAY)),
    taps: optional(z.array(z.unknown()).max(TAPS_MAX)),
    events: optional(z.array(z.unknown()).max(EVENTS_MAX)),
  })
  .strict();
export type ReportInput = z.infer<typeof ReportInput>;
const ResultInput = z.object({ order: z.string().min(1).max(60), outcome: z.enum(OUTCOMES), note: optional(z.string().max(4000)) }).strict();
const keyList = optional(z.array(keyText).max(DRAFTS_MAX));
const TapInput = z.object({ gate: z.string().max(64), quote: z.string().max(4000), sent: keyList, skipped: keyList, approved: keyList, id: optional(z.string().max(64)), source: optional(z.enum(SOURCES)) }).strict();
const DraftInput = z.object({ key: keyText, person: optional(z.string().max(400)), program: optional(z.string().max(120)), channel: optional(z.string().max(40)), kind: optional(z.string().max(40)) }).strict();

export const EventInput = z
  .object({
    type: z.string().regex(EVENT_TYPE, 'a short lower-case name, like founder_yes'),
    idempotency_key: optional(z.string().min(1).max(KEY_MAX).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored')),
    state: optional(z.enum(EVENT_STATES)),
    source: z.enum(SOURCES).nullish().transform((v) => v ?? ('trusted' as const)),
    channel: optional(z.string().min(1).max(40).refine((s) => !UNSTORABLE.test(s), 'holds text that cannot be stored')),
    payload: z.record(z.string(), z.unknown()).nullish().transform((v) => v ?? {}),
  })
  .strict();
export type EventInput = z.infer<typeof EventInput>;

export type EventResult = {
  index: number;
  /** The type as the caller sent it; '' when it could not be read. */
  type: string;
  result: 'stored' | 'duplicate' | 'rejected';
  /** On every event that was not rejected: true when the key was already recorded. */
  duplicate?: boolean;
  event_id?: string;
  reason?: string;
  /** Only when the brain stored an inbound type as `untrusted` though the bot said otherwise. */
  source?: 'untrusted';
  /** `payment_reported` only: the money row as recorded (Stripe's amount, currency and mode for a verified one). */
  money?: MoneyFacts;
  /** `offer_set` only: what the terms page still needs, and its address once it needs nothing. */
  offer?: OfferStatus;
};
/** `report`'s context: the call's, and (tests) how the Stripe reads are made. */
export type ReportContext = BrainContext & { stripe?: ReadOptions };
export type Part = 'results' | 'drafts' | 'taps' | 'people';
/** One reason, and the places in the part's list it applies to (and for a tap, the keys). */
export type Rejected = { in: Part; at: number[]; reason: string; keys?: string[] };
export type ReportReply = {
  project: { slug: string; stage: Stage };
  /** The served day the results, drafts and taps were for. */
  day?: string;
  already_reported?: true;
  stored?: { results?: number; drafts?: number; taps?: number; sent?: number; skipped?: number; posted?: number; submitted?: number; people?: number; approved?: number; people_skipped?: number; drafts_dropped?: number };
  duplicates?: number;
  rejected?: Rejected[];
  /** Only when the report carried events. */
  events?: EventResult[];
  needs_yes?: string[];
  streak?: number;
  come_back_at?: string;
  show_to_builder?: string;
  /** For the bot: what was not stored and why. */
  note?: string;
};
export type ReportRefusal = BrainRefusal;
/** The reply of a report that carried events. */
export type EventsReply = ReportReply & { events: EventResult[] };

type EventRow = { id: string; type: string; state: EventState };
/**
 * What an event is stored under: the project (its row is locked; a stored stage change or first send replaces it),
 * the report's time, and the lines the reply shows the founder.
 */
export type Scope = {
  tx: postgres.TransactionSql;
  project: Project;
  now: Date;
  lines: string[];
  /** Warning lines for the reply, after the others. */
  warnings: string[];
  /** This report call's own name: a yes stored by it allows nothing in it. */
  call: string;
  /** A stage change was stored by this report. */
  moved?: boolean;
  /** A source was marked unreadable by this report: one a report. */
  sourceMarked?: boolean;
  /** Where the terms page stands after the report's last stored `offer_set`. */
  offerLine?: string;
  /** Whether the founder is an EarnKit owner account; read once, when an `offer_set` needs it. */
  owner?: boolean;
  /** What Stripe said for each `payment_reported` with an id, by the event's index; looked up before the transaction. */
  payments: ReadonlyMap<number, Verification>;
};

/** What the day parts of one report are stored under. */
type DayScope = { tx: postgres.TransactionSql; project: Project; now: Date; call: string; row: DayRow; lines: string[]; stored: NonNullable<ReportReply['stored']>; duplicates: number; rejected: Rejected[] };
function reject(d: DayScope, part: Part, at: number, reason: string, key?: string): void {
  let r = d.rejected.find((x) => x.in === part && x.reason === reason);
  if (!r) d.rejected.push((r = { in: part, at: [], reason }));
  if (!r.at.includes(at)) r.at.push(at);
  if (key !== undefined) (r.keys ??= []).push(key);
}
const count = (d: DayScope, what: keyof DayScope['stored'], n = 1): void => void (d.stored[what] = (d.stored[what] ?? 0) + n);

/** One order's result: a row in brain_runs for the day. A done result is never replaced. */
async function storeResult(d: DayScope, at: number, raw: unknown): Promise<void> {
  const parsed = ResultInput.safeParse(raw);
  if (!parsed.success) return reject(d, 'results', at, inputDetail(parsed.error));
  const { order, outcome } = parsed.data;
  const issued = d.row.orders.find((o) => o.id === order);
  if (!issued) return reject(d, 'results', at, NOT_ISSUED);
  const note = parsed.data.note === undefined ? null : (excerpt({ note: parsed.data.note }).payload.note as string);
  const status = outcome === 'failed' ? 'failed' : 'done';
  const [prior] = await d.tx<{ id: string; status: string; outcome: string | null }[]>`SELECT id, status, outcome FROM brain_runs WHERE project_id = ${d.project.id} AND day = ${d.row.day}::date AND step_id = ${order}`;
  if (prior && prior.status === 'done' && prior.outcome !== 'blocked') {
    if (outcome === 'done') d.duplicates++;
    else reject(d, 'results', at, DONE_STAYS);
    return;
  }
  if (prior) await d.tx`UPDATE brain_runs SET status = ${status}, outcome = ${outcome}, note = ${note}, finished_at = ${d.now} WHERE id = ${prior.id}`;
  else
    await d.tx`
      INSERT INTO brain_runs (project_id, role, step_id, status, outcome, note, day, finished_at, created_at)
      VALUES (${d.project.id}, ${issued.role}, ${order}, ${status}, ${outcome}, ${note}, ${d.row.day}::date, ${d.now}, ${d.now})`;
  count(d, 'results');
}

/** One tap: the founder's yes to a gate. The gate `batch` marks each sent key done and each skipped key failed. */
async function storeTap(d: DayScope, at: number, raw: unknown): Promise<void> {
  const no = (reason: string, key?: string) => reject(d, 'taps', at, reason, key);
  const parsed = TapInput.safeParse(raw);
  if (!parsed.success) return no(inputDetail(parsed.error));
  const { gate, quote, sent = [], skipped = [] } = parsed.data;
  const shape = prepare({ type: 'founder_yes', state: 'done', source: parsed.data.source ?? 'trusted', payload: { gate, quote } });
  if (!shape.ok) return no(shape.reason);
  const approved = parsed.data.approved ?? [];
  const batch: { sent?: number; skipped?: number; approved?: number; posted?: number; submitted?: number } = {};
  if ((gate !== 'batch' && sent.length > 0) || (gate !== 'batch' && gate !== PEOPLE_GATE && skipped.length > 0) || (gate !== PEOPLE_GATE && approved.length > 0)) return no(KEYS_NEED_BATCH);
  if (gate === PEOPLE_GATE && approved.length === 0 && skipped.length === 0) return no(PEOPLE_NEED_NAMES);
  // A yes counts only when the founder could have seen a day of this stage: one served since the stage began.
  if (gate !== 'batch' && (d.project.day_called_at === null || d.project.day_called_at.getTime() < d.project.stage_entered_at.getTime())) return no(DAY_FIRST);
  if (gate === RECORD_GATE) {
    // Brain v2.3: the founder's yes makes the proposal the record, only for a proposal a day reply showed, made by an
    // earlier report. The proposal is consumed: one yes, one record. The one it replaces is kept in the event.
    const p = proposedOf(d.project);
    if (p === null || p.shown === undefined || p.call === d.call) return no(NOT_SHOWN);
    // The yes is for one version: the tap names the id the latest day reply showed, and not one shown long ago.
    if (parsed.data.id === undefined || parsed.data.id !== (p.id ?? recId(p.rec))) return no(WRONG_VERSION);
    if (daysBetween(p.shown, dayOf(d.now, clockOf(d.project).zone)) > SHOWN_DAYS) return no(SHOWN_LONG_AGO);
    const record: RecordKept = { confirmed: { rec: p.rec, on: d.row.day } };
    await d.tx`UPDATE brain_projects SET record = ${d.tx.json(record as never)} WHERE id = ${d.project.id}`;
    await d.tx`
      INSERT INTO brain_events (project_id, type, state, source, payload, created_at)
      VALUES (${d.project.id}, 'record_confirmed', 'done', 'trusted', ${d.tx.json({ record: p.rec, was: confirmedOf(d.project), call: d.call } as never)}, ${d.now})`;
    d.project = { ...d.project, record };
    d.lines.push(recordConfirmedLine);
  }
  if (gate === 'batch') {
    const days = [d.row.day, ...(d.row.carried_from === null ? [] : [d.row.carried_from])];
    const keys = [...new Set([...sent, ...skipped])];
    const rows = keys.length === 0 ? [] : await d.tx<{ id: string; key: string; state: EventState; channel: string | null; payload: Record<string, unknown> }[]>`
      SELECT id, idempotency_key AS key, state, channel, payload FROM brain_events
      WHERE project_id = ${d.project.id} AND type = 'send' AND idempotency_key IN ${d.tx(keys)} AND payload->>'day' IN ${d.tx(days)}`;
    const drafts = new Map(rows.map((r) => [r.key, r]));
    // What the tap recorded: `sales` when it touched a message to a person, `any` when it touched any draft.
    const touched = { sales: false, any: false };
    // Posts, comments and applications this tap answered: they no longer wait, so `extras` goes down by them.
    let settled = 0;
    const touch = (row: { payload: Record<string, unknown> }) => {
      touched.any = true;
      if (isSalesKind(row.payload.kind)) touched.sales = true;
    };
    for (const key of new Set(sent)) {
      const row = drafts.get(key);
      if (!row) no(NO_DRAFT, key);
      else if (row.state === 'done') { d.duplicates++; touch(row); }
      else if (row.state === 'failed') no('already recorded as not sent', key);
      // Brain v2.3: a first message drafted before the record or the kit existed is not recorded as sent. A skip is.
      else if ((row.payload.kind ?? 'first') === 'first' && confirmedOf(d.project) === null) no(NO_RECORD, key);
      else if ((row.payload.kind ?? 'first') === 'first' && kitMissing(d.project.materials).length > 0) no(NO_KIT, key);
      else if (!isSalesKind(row.payload.kind)) {
        // Brain v2.2: a post or a comment the founder posted, an application he submitted. No person, no sales limit.
        const problem = row.payload.kind === APPLICATION ? await closedProblem(String(row.payload.program), d.now) : null;
        if (problem !== null) { no(problem, key); continue; }
        await d.tx`UPDATE brain_events SET state = 'done', payload = payload || ${d.tx.json({ done_at: d.now.toISOString() } as never)} WHERE id = ${row.id}`;
        row.state = 'done';
        touch(row);
        settled++;
        const what = row.payload.kind === APPLICATION ? 'submitted' : 'posted';
        batch[what] = (batch[what] ?? 0) + 1;
      } else {
        const facts = await sendFacts(d.tx, d.project, row.payload, d.now, row.id);
        // A first message counts as sent only for a person the founder approved in an earlier report.
        const problem = sendProblem(row.payload, facts) ?? ((row.payload.kind ?? 'first') === 'first' ? sentProblem(await personRow(d.tx, d.project.id, person(row.payload.recipient)), d.call) : null);
        if (problem !== null) { no(problem, key); continue; }
        const stamp = { done_at: d.now.toISOString() };
        await d.tx`UPDATE brain_events SET state = 'done', payload = payload || ${d.tx.json(stamp as never)} WHERE id = ${row.id}`;
        row.state = 'done';
        touch(row);
        // The person's row on the list: sent is recorded here and nowhere else.
        await markSent(d.tx, d.project, person(row.payload.recipient), d.now);
        batch.sent = (batch.sent ?? 0) + 1;
        if (d.project.first_send_at === null) {
          const review_at = new Date(d.now.getTime() + REVIEW_AFTER_MS);
          await d.tx`UPDATE brain_projects SET first_send_at = ${d.now}, review_at = ${review_at} WHERE id = ${d.project.id} AND first_send_at IS NULL`;
          d.project = { ...d.project, first_send_at: d.now, review_at };
        }
      }
    }
    for (const key of new Set(skipped)) {
      const row = drafts.get(key);
      if (!row) no(NO_DRAFT, key);
      else if (row.state === 'failed') { d.duplicates++; touch(row); }
      else if (row.state === 'done') no('already recorded as sent', key);
      else {
        await d.tx`UPDATE brain_events SET state = 'failed', payload = payload || ${d.tx.json({ failed_at: d.now.toISOString(), skipped: true } as never)} WHERE id = ${row.id}`;
        row.state = 'failed';
        touch(row);
        if (!isSalesKind(row.payload.kind)) settled++;
        batch.skipped = (batch.skipped ?? 0) + 1;
      }
    }
    // `batch_tapped_at` is the tap on the day's messages to people. A tap that recorded one of them as sent or skipped
    // sets it; one whose every key is refused does not. Brain v2.2: a tap that names only a post, a comment or an
    // application sets it only when no message waits and no Sell order of the day still awaits its drafts, so
    // messages drafted later the same day are still taken. `extras` counts the posts, comments and applications that
    // still wait. The streak needs one message sent.
    if (settled > 0) {
      await d.tx`UPDATE brain_days SET extras = GREATEST(extras - ${settled}, 0) WHERE id = ${d.row.id}`;
      d.row = { ...d.row, extras: Math.max(0, d.row.extras - settled) };
    }
    if (touched.any) {
      let close = touched.sales;
      if (!close) {
        const [left] = await d.tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM brain_events WHERE project_id = ${d.project.id} AND type = 'send' AND state = 'intended' AND payload->>'day' IN ${d.tx(days)}
            AND COALESCE(payload->>'kind', 'first') IN ${d.tx([...SEND_KINDS])}`;
        const selling = d.row.orders.filter((o) => o.lane === 'sell' && o.id !== PEOPLE_ORDER).map((o) => o.id);
        const answered = selling.length === 0 ? [] : await d.tx<{ step_id: string }[]>`SELECT DISTINCT step_id FROM brain_runs WHERE project_id = ${d.project.id} AND day = ${d.row.day}::date AND step_id IN ${d.tx(selling)}`;
        close = left.n === 0 && answered.length === selling.length;
      }
      if (close) {
        await d.tx`UPDATE brain_days SET batch_tapped_at = COALESCE(batch_tapped_at, ${d.now}), batch_sent_at = COALESCE(batch_sent_at, ${batch.sent ? d.now : null}) WHERE id = ${d.row.id}`;
        d.row = { ...d.row, batch_tapped_at: d.row.batch_tapped_at ?? d.now };
      }
    }
    if (batch.sent) count(d, 'sent', batch.sent);
    if (batch.skipped) count(d, 'skipped', batch.skipped);
    if (batch.posted) count(d, 'posted', batch.posted);
    if (batch.submitted) count(d, 'submitted', batch.submitted);
  }
  if (gate === PEOPLE_GATE) {
    // The founder's answer on the people: a skip is final, an approval counts from the next report.
    const t = await tapPeople(d.tx, d.project, approved, skipped, d.call, d.now);
    for (const r of t.rejected) no(r.reason, r.person);
    d.duplicates += t.duplicates;
    if (t.approved) count(d, 'approved', (batch.approved = t.approved));
    if (t.skipped) count(d, 'people_skipped', (batch.skipped = t.skipped));
    if (t.dropped) {
      count(d, 'drafts_dropped', t.dropped);
      // A batch whose every draft the skip dropped has nothing left to tap: it is closed.
      const days = [d.row.day, ...(d.row.carried_from === null ? [] : [d.row.carried_from])];
      const [left] = await d.tx<{ n: number }[]>`SELECT count(*)::int AS n FROM brain_events WHERE project_id = ${d.project.id} AND type = 'send' AND state = 'intended' AND payload->>'day' IN ${d.tx(days)}`;
      if (left.n === 0 && d.row.drafts + d.row.extras > 0 && d.row.batch_tapped_at === null) {
        await d.tx`UPDATE brain_days SET batch_tapped_at = ${d.now} WHERE id = ${d.row.id}`;
        d.row = { ...d.row, batch_tapped_at: d.now };
      }
    }
  }
  await d.tx`
    INSERT INTO brain_events (project_id, type, state, source, payload, created_at)
    VALUES (${d.project.id}, 'founder_yes', 'done', 'trusted', ${d.tx.json({ gate, quote, day: d.row.day, call: d.call, ...batch } as never)}, ${d.now})`;
  count(d, 'taps');
}

/** One suggested person (people.ts `suggest`): a row on the project's list, in status suggested. */
async function storePerson(d: DayScope, at: number, raw: unknown): Promise<void> {
  if (tooDeep(raw, 2) || unstorable(raw)) return reject(d, 'people', at, 'a person is person, channel, source, known and why, as plain text');
  const r = await suggest(d.tx, d.project, d.row, raw, d.now);
  if (r.result === 'rejected') return reject(d, 'people', at, r.reason);
  if (r.result === 'duplicate') d.duplicates++;
  else count(d, 'people');
}

/**
 * Brain v2.2: a post, a comment or an application, prepared for the founder's tap in the day's batch. `payload` is
 * the prepared one: the kind, and for an application the program. Taken only when the day issued the order for it
 * and inside the day's cap for its kind, carried drafts counted in. It names no person and is no sales message: the
 * people list, the legal review and the limits of messages are not read.
 */
async function storePrepared(d: DayScope, key: string, kind: string, channel: string | undefined, payload: Record<string, unknown>, no: (reason: string) => void): Promise<void> {
  const order = kind === APPLICATION ? GRANTS_ORDER : CONTENT_ORDER;
  if (!d.row.orders.some((o) => o.id === order)) return no(NO_SELL_ORDER);
  // The cap: what is prepared for today (the founder's, for a post or a comment) and what still waits from the carried
  // day. A carried draft that was posted, submitted or skipped takes no room.
  const [waits] = d.row.carried_from === null ? [{ n: 0 }] : await d.tx<{ n: number }[]>`
    SELECT count(*)::int AS n FROM brain_events WHERE project_id = ${d.project.id} AND type = 'send' AND payload->>'kind' = ${kind} AND payload->>'day' = ${d.row.carried_from} AND state = 'intended'`;
  const cap = PREPARED_CAPS[kind];
  if (waits.n + (await preparedOn(d.tx, d.project, kind, d.row.day)) >= cap.max) return no(cap.line);
  if (kind === APPLICATION) {
    // One application per program per founder, ever, across his projects: drafted, submitted or skipped by him.
    // A dropped one may be drafted again.
    const program = String(payload.program);
    const prior = (await appliedPrograms(d.tx, d.project.builder_id)).has(program);
    if (prior) return no(ONE_APPLICATION);
    const problem = await applicationProblem(d.project, program, d.now);
    if (problem !== null) return no(problem);
  }
  await d.tx`
    INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at)
    VALUES (${d.project.id}, 'send', ${key}, 'intended', 'trusted', ${kind === APPLICATION ? null : (channel ?? null)}, ${d.tx.json({ ...payload, day: d.row.day } as never)}, ${d.now})`;
  await d.tx`UPDATE brain_days SET extras = extras + 1 WHERE id = ${d.row.id}`;
  d.row = { ...d.row, extras: d.row.extras + 1 };
  count(d, 'drafts');
}

/** One draft: a send in state `intended` that carries the day's date. The day's batch is its drafts. */
async function storeDraft(d: DayScope, at: number, raw: unknown): Promise<void> {
  const no = (reason: string) => reject(d, 'drafts', at, reason);
  const parsed = DraftInput.safeParse(raw);
  if (!parsed.success) return no(inputDetail(parsed.error));
  const { key, person, channel } = parsed.data;
  const kind = parsed.data.kind ?? 'first';
  // Brain v2.3: nothing is prepared about a founder and a company the founder has not confirmed.
  if (confirmedOf(d.project) === null) return no(NO_RECORD);
  const shape = prepare({ type: 'send', state: 'intended', source: 'trusted', channel, payload: { recipient: person, program: parsed.data.program, kind } });
  if (!shape.ok) return no(shape.reason);
  const [prior] = await d.tx<{ type: string }[]>`SELECT type FROM brain_events WHERE project_id = ${d.project.id} AND idempotency_key = ${key}`;
  if (prior) return prior.type === 'send' ? void d.duplicates++ : no(`this key is already used by a ${prior.type} event`);
  if (d.row.batch_tapped_at !== null) return no(BATCH_CLOSED);
  if (!isSalesKind(kind)) return storePrepared(d, key, kind, channel, shape.payload, no);
  // Brain v2.3: no first message before the sales kit is complete, whatever the day ordered.
  if (kind === 'first' && kitMissing(d.project.materials).length > 0) return no(NO_KIT);
  if (!d.row.orders.some((o) => (kind === 'first' ? o.id === 'sell-first' : o.lane === 'sell' && o.id !== PEOPLE_ORDER))) return no(NO_SELL_ORDER);
  if (person === undefined) return no(BAD_PERSON);
  const facts = await sendFacts(d.tx, d.project, shape.payload, d.now);
  if (!facts.legalReviewed) return no(NO_LEGAL_REVIEW);
  if (facts.skipped) return no(MARKED_SKIP);
  // A first message is for a suggested or approved person; a follow-up and a reply for one who was sent a message.
  const who = String(shape.payload.recipient);
  const problem = draftProblem(kind, await personRow(d.tx, d.project.id, who), facts, kind === 'first' ? await suggestedHeld(d.tx, d.project.id) : 0, d.call)
    ?? (kind === 'reply' && facts.repliesToday >= REPLIES_PER_DAY ? REPLY_LIMIT : null);
  if (problem !== null) return no(problem);
  if (kind === 'follow_up' && facts.followedUp) return no(ONE_FOLLOW_UP);
  const days = [d.row.day, ...(d.row.carried_from === null ? [] : [d.row.carried_from])];
  const [held] = await d.tx<{ first: number; other: number }[]>`
    SELECT (count(*) FILTER (WHERE payload->>'kind' = 'first'))::int AS first, (count(*) FILTER (WHERE payload->>'kind' IN ('follow_up', 'reply')))::int AS other FROM brain_events
    WHERE project_id = ${d.project.id} AND type = 'send' AND payload->>'day' IN ${d.tx(days)} AND state <> 'failed'`;
  if (kind === 'first' ? held.first >= FIRST_MAX : held.other >= OTHER_MAX) return no(kind === 'first' ? firstMaxLine : otherMaxLine);
  await d.tx`
    INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at)
    VALUES (${d.project.id}, 'send', ${key}, 'intended', 'trusted', ${channel ?? null}, ${d.tx.json({ ...shape.payload, day: d.row.day } as never)}, ${d.now})`;
  if (kind === 'first') await markDrafted(d.tx, d.project.id, who, d.now);
  await d.tx`UPDATE brain_days SET drafts = drafts + 1 WHERE id = ${d.row.id}`;
  d.row = { ...d.row, drafts: d.row.drafts + 1 };
  count(d, 'drafts');
}

/** An event as read from the caller, or why it could not be read. Pure. */
export function readEvent(raw: unknown): { ok: true; event: EventInput } | { ok: false; type: string; reason: string } {
  const sent = raw && typeof raw === 'object' && typeof (raw as { type?: unknown }).type === 'string' ? (raw as { type: string }).type : '';
  const type = EVENT_TYPE.test(sent) ? sent : '';
  const bad = (reason: string) => ({ ok: false as const, type, reason });
  if (tooDeep(raw, PAYLOAD_MAX_DEPTH + 1)) return bad(`nested too deep: at most ${PAYLOAD_MAX_DEPTH} levels in a payload`);
  const parsed = EventInput.safeParse(raw);
  if (!parsed.success) return bad(inputDetail(parsed.error));
  const e = parsed.data;
  if (unstorable(e.payload)) return bad('the payload holds text that cannot be stored');
  if (bytes(e.payload) > PAYLOAD_MAX_BYTES) return bad(`the payload is over ${PAYLOAD_MAX_BYTES} bytes`);
  if (Object.hasOwn(NOT_EVENTS, e.type)) return bad(NOT_EVENTS[e.type]);
  return { ok: true, event: e };
}

/** One event, decided and written. `index` and `sent` (the type as the caller wrote it) go back in the result. */
async function storeEvent(s: Scope, index: number, raw: unknown): Promise<EventResult> {
  const read = readEvent(raw);
  if (!read.ok) return { index, type: read.type, result: 'rejected', reason: read.reason };
  const e = read.event;
  const type = (raw as { type: string }).type;
  const rejected = (reason: string): EventResult => ({ index, type, result: 'rejected', reason });
  const side = isSideEffect(e.type);
  if (side && (e.idempotency_key === undefined || e.state === undefined)) return rejected(`${e.type} needs idempotency_key and state`);
  const state: EventState = side ? e.state! : 'done';
  const source = storedSource(e.type, e.source);
  const forced = source !== e.source ? { source: 'untrusted' as const } : {};
  const guarded: GuardEvent = { type: e.type, state, source, channel: e.channel, payload: e.payload };
  // The checks that need no stored fact come first, so an untrusted side effect is refused whatever its key says.
  if (e.type === 'offer_set' && s.owner === undefined) {
    const [b] = await s.tx<{ github_id: string | null }[]>`SELECT github_id::text AS github_id FROM builders WHERE id = ${s.project.builder_id}`;
    s.owner = isOwnerGithubId(b?.github_id);
  }
  const by = { owner: s.owner === true };
  // Brain v2.3: a material and a record are claims that something exists: no other state is taken as one.
  if ((e.type === 'material' || e.type === 'record_set') && e.state !== undefined && e.state !== 'done') return rejected(MATERIAL_STATE);
  const shape = prepare(guarded, by);
  if (!shape.ok) {
    // A refused link sent in place of a kept one: the kept link stays, and the brief names it to the founder again.
    const kind = e.type === 'material' && source === 'trusted' ? (e.payload as { kind?: unknown }).kind : undefined;
    const kept = (MATERIALS as readonly unknown[]).includes(kind) ? s.project.materials?.[kind as MaterialKind] : undefined;
    if (kept && kept.said !== '') {
      const materials: Materials = { ...s.project.materials, [kind as MaterialKind]: { ...kept, said: '' } };
      await s.tx`UPDATE brain_projects SET materials = ${s.tx.json(materials as never)} WHERE id = ${s.project.id}`;
      s.project = { ...s.project, materials };
    }
    return rejected(shape.reason);
  }

  let prior: EventRow | undefined;
  if (e.idempotency_key !== undefined) {
    [prior] = await s.tx<EventRow[]>`
      SELECT id, type, state FROM brain_events WHERE project_id = ${s.project.id} AND idempotency_key = ${e.idempotency_key}`;
    if (prior && prior.type !== e.type) return rejected(`this idempotency_key is already used by a ${prior.type} event`);
  }
  if (state !== 'intended' && side) {
    if (!prior) return rejected(INTENDED_FIRST);
    if (prior.state === state) return { index, type, result: 'duplicate', duplicate: true, event_id: String(prior.id), reason: ALREADY_RECORDED };
    if (prior.state !== 'intended') return rejected(`already recorded as ${prior.state}`);
    // What came with the outcome (a message id, a post URL) is kept, cut like any other reported text.
    const result = Object.keys(e.payload).length > 0 ? { result: excerpt(e.payload).payload } : {};
    const stamp = { [state === 'done' ? 'done_at' : 'failed_at']: s.now.toISOString(), ...result };
    await s.tx`UPDATE brain_events SET state = ${state}, payload = payload || ${s.tx.json(stamp as never)} WHERE id = ${prior.id}`;
    return { index, type, result: 'stored', duplicate: false, event_id: String(prior.id) };
  }
  if (prior) return { index, type, result: 'duplicate', duplicate: true, event_id: String(prior.id), reason: ALREADY_RECORDED };

  // The exit of the stage, from the one function the brief's hint uses.
  let met: boolean | undefined;
  if (e.type === 'stage_change') {
    if (s.moved) return rejected(ONE_MOVE);
    if (shape.payload.to === NEXT_STAGE[s.project.stage]) {
      const { zone } = clockOf(s.project);
      const today = dayOf(s.now, zone);
      met = exitMet(s.project.stage, await loadFacts(s.tx, s.project, zone, today, s.now, await readMoney(s.tx, s.project, zone, today, null), { first: 0, other: 0 }));
    }
  }
  const allowed = await guard(s.tx, s.project, guarded, s.now, by, { call: s.call, exitMet: met });
  if (!allowed.ok) return rejected(allowed.reason);
  if (e.type === 'material') {
    if (s.project.stage === 'killed') return rejected(KILLED_MATERIAL);
    // The same link again changes nothing and is not named to the founder again.
    const kept = s.project.materials?.[allowed.payload.kind as MaterialKind];
    if (kept && kept.url === allowed.payload.url) return { index, type, result: 'duplicate', duplicate: true, reason: ALREADY_RECORDED };
    // One link, one material: not a second kind of this project, and not a link another founder's project holds.
    const url = String(allowed.payload.url);
    const twice = Object.entries(s.project.materials ?? {}).some(([k, m]) => k !== allowed.payload.kind && m.url === url);
    const [taken] = twice ? [] : await s.tx`
      SELECT 1 FROM brain_projects p, jsonb_each(p.materials) m WHERE p.builder_id <> ${s.project.builder_id} AND m.value->>'url' = ${url} LIMIT 1`;
    if (twice || taken) return rejected(LINK_USED);
  }
  if (e.type === 'record_set') {
    if (s.project.stage === 'killed') return rejected(KILLED_RECORD);
    const rec = allowed.payload as Rec;
    const kept = s.project.record ?? {};
    // The same proposal again, or the confirmed record with nothing proposed, changes nothing.
    if (kept.proposed ? sameRec(kept.proposed.rec, rec) : sameRec(kept.confirmed?.rec, rec)) return { index, type, result: 'duplicate', duplicate: true, reason: ALREADY_RECORDED };
  }
  if (e.type === 'source_unreadable') {
    if (s.sourceMarked) return rejected(ONE_SOURCE);
    s.sourceMarked = true;
  }
  let stored: { payload: Record<string, unknown>; money?: MoneyFacts } = { payload: allowed.payload };
  if (e.type === 'payment_reported') {
    const claim = allowed.payload as PaymentClaim;
    const paid = await recordPayment(s.tx, s.project.id, claim, s.payments.get(index), s.now);
    if (paid.result === 'rejected') return rejected(paid.reason);
    if (paid.result === 'duplicate') return { index, type, result: 'duplicate', duplicate: true, reason: ALREADY_RECORDED_PAYMENT, money: paid.money };
    stored = { payload: { ...claim, money_id: paid.money_id, ...paid.money }, money: paid.money };
  }
  if (e.type === 'person_status') {
    // replied and call are the bot's claims; paid is taken only with a verified payment row of this project.
    const { stripe_id: _id, ...claim } = allowed.payload as { person: string; status: 'replied' | 'call' | 'paid'; stripe_id?: string };
    const set = await setStatus(s.tx, s.project, allowed.payload as never, s.now, s.call);
    if (!set.ok) return rejected(set.reason);
    stored = { payload: { ...claim, ...(set.money_id === undefined ? {} : { money_id: set.money_id }) } };
  }
  const [row] = await s.tx<{ id: string }[]>`
    INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at)
    VALUES (${s.project.id}, ${e.type}, ${e.idempotency_key ?? null}, ${state}, ${source}, ${e.channel ?? null}, ${s.tx.json(stored.payload as never)}, ${s.now})
    RETURNING id`;
  // A yes is used once: the thing it allowed stamps it.
  if (allowed.yes !== undefined) await s.tx`UPDATE brain_events SET payload = payload || ${s.tx.json({ used_by: String(row.id) } as never)} WHERE id = ${allowed.yes}`;
  if (e.type === 'stage_change') {
    const stage = allowed.payload.to as Stage;
    await s.tx`UPDATE brain_projects SET stage = ${stage}, stage_entered_at = ${s.now} WHERE id = ${s.project.id}`;
    // The move is the founder's yes alone; one whose exit is not met says so in one line.
    if (met === false) s.warnings.push(exitWarning(s.project.stage));
    s.project = { ...s.project, stage, stage_entered_at: s.now };
    s.moved = true;
    s.lines.push(`The project is now in ${stage}.`);
  }
  if (e.type === 'material') {
    const { kind, url, host } = allowed.payload as { kind: MaterialKind; url: string; host: string };
    const materials: Materials = { ...s.project.materials, [kind]: { url, host, on: dayOf(s.now, clockOf(s.project).zone), said: '' } };
    await s.tx`UPDATE brain_projects SET materials = ${s.tx.json(materials as never)} WHERE id = ${s.project.id}`;
    s.project = { ...s.project, materials };
  }
  if (e.type === 'record_set') {
    // A proposal, for the founder's yes. The confirmed record sent again withdraws a proposal that waits.
    const rec = allowed.payload as Rec;
    const { proposed: _old, ...kept } = s.project.record ?? {};
    const record: RecordKept = sameRec(kept.confirmed?.rec, rec) ? kept : { ...kept, proposed: { rec, id: recId(rec), call: s.call, on: dayOf(s.now, clockOf(s.project).zone) } };
    await s.tx`UPDATE brain_projects SET record = ${s.tx.json(record as never)} WHERE id = ${s.project.id}`;
    s.project = { ...s.project, record };
  }
  if (e.type === 'source_unreadable') s.project = { ...s.project, people_off: await sourceOff(s.tx, s.project, String(allowed.payload.source), s.now) };
  let offer: OfferStatus | undefined;
  if (e.type === 'offer_set') {
    // Only the fields readOffer returned: its keys are the offer columns, never a Stripe key-name column.
    const fields = allowed.payload as OfferFields;
    // The page's date moves only when something the page shows changed.
    const offer_set_at = changedPageFields(fields, s.project).length > 0 ? s.now : s.project.offer_set_at;
    if (Object.keys(fields).length > 0) await s.tx`UPDATE brain_projects SET ${s.tx(fields as Record<string, unknown>)}, offer_set_at = ${offer_set_at} WHERE id = ${s.project.id}`;
    s.project = { ...s.project, ...fields, offer_set_at };
    offer = offerStatus(s.project);
    // One line however many parts one report carries: the last says where the page stands.
    s.offerLine = offerLine(offer);
  }
  return { index, type, result: 'stored', duplicate: false, event_id: String(row.id), ...forced, ...(stored.money ? { money: stored.money } : {}), ...(offer ? { offer } : {}) };
}

/**
 * Looks up in Stripe every `payment_reported` of a report that carries a `stripe_id` and would otherwise be read
 * (trusted, well formed), before any lock is taken. The project is resolved without a lock, only for its id and its
 * two key names and its payment tag. A report already taken under its `key` looks nothing up. At most
 * PAYMENT_LOOKUPS_MAX ids are looked up, and none after the first answer that says Stripe could not be reached.
 * Returns the project the lookups were for and each verdict by event index.
 */
async function lookUpPayments(builderId: number, input: ReportInput, o: ReadOptions | undefined, db: Db): Promise<{ projectId: string | null; byIndex: Map<number, Verification> }> {
  const byIndex = new Map<number, Verification>();
  const ids: [number, string][] = [];
  for (const [index, raw] of (input.events ?? []).entries()) {
    const read = readEvent(raw);
    if (!read.ok || read.event.type !== 'payment_reported') continue;
    const e = read.event;
    const shape = prepare({ type: e.type, state: 'done', source: storedSource(e.type, e.source), channel: e.channel, payload: e.payload });
    if (shape.ok && typeof shape.payload.stripe_id === 'string') ids.push([index, shape.payload.stripe_id]);
  }
  if (ids.length === 0) return { projectId: null, byIndex };
  const found = await resolveProject(builderId, input.project, db);
  if (!found.ok) return { projectId: null, byIndex };
  const projectId = found.project.id;
  // A report that will be refused whole asks Stripe nothing.
  if ((await db`SELECT 1 FROM brain_days WHERE project_id = ${projectId} LIMIT 1`).length === 0) return { projectId: null, byIndex };
  if (input.key !== undefined) {
    const taken = await db`SELECT 1 FROM brain_events WHERE project_id = ${projectId} AND idempotency_key = ${input.key} LIMIT 1`;
    if (taken.length > 0) return { projectId, byIndex };
  }
  const keys = await keyNames(projectId, db);
  if (!keys) return { projectId: null, byIndex };
  const seen = new Map<string, Verification>();
  // Once Stripe has not answered, nothing more is asked of it for this report: one timeout, not one per id.
  let down = false;
  for (const [index, id] of ids) {
    if (!seen.has(id)) {
      const verdict: Verification = down ? { ok: false, reason: STRIPE_UNREACHABLE, unavailable: true } : seen.size < PAYMENT_LOOKUPS_MAX ? await verifyPayment(id, keys, found.project.payment_tag, o) : { ok: false, reason: TOO_MANY_PAYMENTS };
      if (!verdict.ok && verdict.unavailable) down = true;
      seen.set(id, verdict);
    }
    byIndex.set(index, seen.get(id)!);
  }
  return { projectId, byIndex };
}

type ReportEventRow = { id: string; type: string; payload: { reply?: ReportReply } };

/** One report. `args` is the tool's input as the caller sent it. */
export async function report(ctx: ReportContext, args: unknown, db: Db = sql()): Promise<ReportReply | ReportRefusal> {
  const builderId = ctx.builderId;
  if (builderId === null) return signInRefusal(ctx, 'report');
  const parsed = ReportInput.safeParse(args);
  if (!parsed.success) return badInput(inputDetail(parsed.error));
  const input = parsed.data;
  const sent = input.usage_pct;
  const usage = sent === undefined || sent === null ? null : readUsage(sent);
  if (sent !== undefined && sent !== null && usage === null) return badInput('usage_pct: a number from 0 to 100, like 41', USAGE_LINE);
  const size = (list?: unknown[]): number => (list ?? []).length;
  const dayParts = size(input.results) + size(input.drafts) + size(input.taps) + size(input.people) > 0;
  if (!dayParts && usage === null && size(input.events) === 0) return badInput('a report carries results, drafts, people, taps or events', NOTHING_TO_REPORT_LINE);
  // The Stripe reads, before the transaction: a slow answer never holds a row lock.
  const looked = await lookUpPayments(builderId, input, ctx.stripe, db);
  const result = await inTx(db, async (tx): Promise<ReportReply | ReportRefusal | 'sign_in'> => {
    const locked = await lockedProject(tx, builderId, 'report', (t) => resolveProject(builderId, input.project, t));
    if (locked === 'sign_in' || 'refused' in locked) return locked;
    const project = locked.project;
    // A report already taken under this key: its stored reply, and nothing is written.
    const [taken] = input.key === undefined ? [] : await tx<ReportEventRow[]>`SELECT id, type, payload FROM brain_events WHERE project_id = ${project.id} AND idempotency_key = ${input.key}`;
    if (taken && (taken.type !== 'report' || !taken.payload.reply)) return badInput('key: already used as the key of a draft or an event');
    if (taken) return { ...taken.payload.reply!, already_reported: true };
    // A report is for the latest served day. With none served nothing is taken.
    const [row] = await tx<DayRow[]>`SELECT ${DAY_COLUMNS(tx)} FROM brain_days WHERE project_id = ${project.id} ORDER BY day DESC LIMIT 1`;
    if (!row) return badInput(NOT_SERVED);
    let ownId: string | null = null;
    if (input.key !== undefined) {
      const [own] = await tx<{ id: string }[]>`
        INSERT INTO brain_events (project_id, type, idempotency_key, state, source, payload, created_at)
        VALUES (${project.id}, 'report', ${input.key}, 'done', 'trusted', '{}'::jsonb, ${ctx.now})
        RETURNING id`;
      ownId = own.id;
    }
    // Lookups made for another project than the one now locked (a project made or killed in between) are not used.
    const payments = looked.projectId !== null && String(looked.projectId) === String(project.id) ? looked.byIndex : new Map<number, Verification>();
    const call = randomBytes(8).toString('hex');
    const scope: Scope = { tx, project, now: ctx.now, lines: [], warnings: [], payments, call };
    const d: DayScope = { tx, project, now: ctx.now, call, row, lines: scope.lines, stored: {}, duplicates: 0, rejected: [] };
    const { zone, briefTime } = clockOf(project);
    // A usage figure is for the day in progress: one sent after its date is not stored.
    const stale = usage !== null && dayOf(ctx.now, zone) !== row.day;
    if (usage !== null && !stale) await tx`UPDATE brain_days SET usage_end = ${usage} WHERE id = ${row.id}`;
    for (const [at, raw] of (input.taps ?? []).entries()) await storeTap(d, at, raw);
    for (const [at, raw] of (input.results ?? []).entries()) await storeResult(d, at, raw);
    scope.project = d.project;
    const events: EventResult[] = [];
    for (const [index, raw] of (input.events ?? []).entries()) events.push(await storeEvent(scope, index, raw));
    d.project = scope.project;
    for (const [at, raw] of (input.people ?? []).entries()) await storePerson(d, at, raw);
    for (const [at, raw] of (input.drafts ?? []).entries()) await storeDraft(d, at, raw);
    const lines = [...scope.lines, ...(scope.offerLine === undefined ? [] : [scope.offerLine]), ...scope.warnings];
    const reply: ReportReply = { project: { slug: scope.project.slug, stage: scope.project.stage } };
    if (stale) reply.note = USAGE_NOT_STORED;
    if (dayParts) {
      const [now_] = await tx<DayRow[]>`SELECT ${DAY_COLUMNS(tx)} FROM brain_days WHERE id = ${d.row.id}`;
      const owed = now_.drafts + now_.extras > 0 && now_.batch_tapped_at === null;
      const done = await tx<{ step_id: string }[]>`SELECT step_id FROM brain_runs WHERE project_id = ${project.id} AND day = ${now_.day}::date AND status IN ('done', 'failed')`;
      const over = !owed && now_.orders.every((o) => done.some((r) => r.step_id === o.id));
      const streak = await streakOf(tx, project.id);
      Object.assign(reply, {
        day: now_.day,
        ...(Object.keys(d.stored).length > 0 ? { stored: d.stored } : {}),
        ...(d.duplicates > 0 ? { duplicates: d.duplicates } : {}),
        ...(d.rejected.length > 0 ? { rejected: d.rejected } : {}),
        ...(owed ? { needs_yes: ['batch'] } : {}),
        ...(streak === undefined ? {} : { streak }),
        ...(over ? { come_back_at: comeBackAt(now_.day, zone, briefTime, ctx.now) } : {}),
      });
    }
    if (events.length > 0 || !dayParts) reply.events = events;
    if (lines.length > 0) reply.show_to_builder = lines.join(' ');
    if (ownId !== null) await tx`UPDATE brain_events SET payload = ${tx.json({ reply } as never)} WHERE id = ${ownId}`;
    return reply;
  });
  return result === 'sign_in' ? signInRefusal(ctx, 'report') : result;
}
