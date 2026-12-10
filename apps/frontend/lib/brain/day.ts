/**
 * Brain v2.0: `day`. One call returns the whole day: the orders, the brief's facts, the lanes held and when to come
 * back. Only Chief calls it. A day is a calendar date in the project's time zone; the first call on a date makes that
 * day's row and fixes its orders, and every later call that date returns the same day: the orders with no result
 * yet, or nothing due.
 *
 * The reply (compact JSON; no null, no empty list, no key with nothing in it):
 *   day, project { slug, stage }, brief, orders, held, then, come_back_at
 *
 * `brief` holds only numbers the brain checked (money, from Stripe) or recorded itself (the batch, usage as Chief gave
 * it). A count that came from a bot's reading goes in an order's `facts`, never in `brief`.
 * - money: verified live payments that still count, as text by currency, their number, how many are new since the
 *   last day, and the number of verified test payments. A stated amount and a test amount are never added in.
 *   Before the day is built the verified payments of the last 60 days are read in Stripe again, at most once per
 *   date (money.ts `recheckPayments`); one found refunded or disputed stops counting and is counted in `reversed`.
 * - yesterday: the last served day's batch, when it had drafts: sent or unsent, and how many were sent and skipped.
 * - people (Brain v2.1, people.ts): the suggested people waiting for the founder's answer, at most 10, warm first.
 *   They are Growth's claims and `why` is Growth's words. Beside them: how many more wait, how many are approved and
 *   wait for a message, how many were sent and how many paid (counted), and `reported` (Growth's claims).
 * - needs_yes: what waits for the founder: the legal review, a stage move whose exit is met, the people, today's batch.
 * - dates: the delivery date and the review date, one sentence each.
 * - usage: the share of the week used as Chief gave it, the founder's share, and the date the week resets.
 * - stuck: orders with no done result on the last 3 served days.
 *
 * Sizing (usage.ts): lanes are kept while their cost fits today's allowance; a lane cut is listed in `held`. With the
 * week's share spent there are no orders, and `then` says so.
 *
 * `read: "record"` returns the record read (read.ts) in place of the day, and writes nothing.
 *
 * `idea` starts a project (or, for a project with no idea yet, becomes its note). A call with no idea on a project
 * with none gets one order for ideas. A killed project named in the call gets no orders. Brain v2.3: the idea is a
 * raw note: it is kept for the retry check and is in no reply. What the bots may say about the founder and the
 * company is the confirmed record (record.ts): `record` on every reply with orders. With none confirmed the only
 * order is `record`; a proposed one is in `brief.record_proposed` (a bot's claim) with `record` in `needs_yes`.
 *
 * Everything is decided in one transaction under the locks every brain write takes (the founder's row, then the
 * project's), so two calls at once make one day row.
 *
 * The batch of a day is its drafts (send events in state `intended` that carry the day's date). It has its tap when
 * a batch tap names one of its drafts, sent or skipped (`batch_tapped_at`), and it is sent when one key was sent
 * (`batch_sent_at`). Three rules read only what the brain wrote:
 * - Carry-over: when a day is made and the previous served day's batch has no tap, its drafts are carried into the
 *   new day (`brief.carried`) and count toward today's `max`. A batch is carried once: a draft still unsent when the
 *   day after is made is closed as dropped (`brief.dropped`); its key stays recorded, so nothing is sent twice.
 * - The build hold: a day is made with no Build orders while the last batch prepared has no tap and is carried
 *   into it. Once its drafts are dropped nothing is owed for it and the hold ends. Sell orders go on.
 * - The streak: the days in a row, back from the latest, whose batch was sent. A day with no batch and a date with
 *   no call do not break it or add to it. A batch sent a day late counts for the day it was sent on.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { inTx, sql, type Db } from '../v5/db';
import { inputDetail } from '../v5/tool-input';
import { badInput, lockedProject, optionalText, signInRefusal, type BrainContext, type BrainRefusal } from './access';
import { addDays, comeBackAt, dayOf, daysBetween, daysUntilReset, isBriefTime, isZone, nextReset, weekStart, DEFAULT_BRIEF_TIME, DEFAULT_ZONE } from './calendar';
import { GRANTS_DUE_DAYS, GRANTS_OFF_LINE, grantFacts, refreshGrants, type GrantDeps } from './grants';
import { KIT, kitLine, kitMissing, linksOf, materialOrder, newOn, nextDue, type MaterialKind } from './materials';
import { recheckPayments } from './money';
import { missingTermsFields, termsUrl } from './offer';
import { APPLICATION, APPLICATIONS_MAX, COMMENTS_MAX, preparedOn, HIDDEN, LEGAL_GATE, POSTS_MAX, SEND_KINDS, person, sentLength, skippedPeople } from './guards';
import { CONTENT_ORDER, GRANTS_ORDER, FOLLOW_UP_AFTER_DAYS, NEXT_STAGE, OTHER_MAX, PEOPLE_ORDER, PRE_RECORD, exitMet, moneyText, orderOf, ordersFor, type ContentFacts, type DayFacts, type Order } from './orders';
import { BUDGETS } from './budget';
import { BRIEF_PEOPLE_OVERHEAD, PEOPLE_GATE, peopleBrief, peopleWaiting, peopleFacts, type BriefPeople } from './people';
import { IDEA_NOT_STORED, openProject, resolveProject, type Project, type Stage } from './projects';
import { RECORD_GATE, RECORD_ORDER, confirmedOf, proposedOf, recId, type Rec } from './record';
import { readRecord, type RecordReply } from './read';
import type { ReadOptions } from './stripe-read';
import { ASK_USAGE, laneOf, readUsage, sizeDay, spentLine, type AnyLane, type Lane } from './usage';

type Tx = postgres.TransactionSql;

export const USAGE_LINE = 'Send usage_pct as a number from 0 to 100.';
/** A follow-up is asked for until the first message is this many dates old. */
export const FOLLOW_UP_UNTIL_DAYS = 14;
/** The review date is in the brief from this many days before it. */
export const REVIEW_NOTICE_DAYS = 7;
/** An order is stuck after this many served days in a row with no done result. */
export const STUCK_AFTER_DAYS = 3;
export const THEN_TAPS = 'The results are in. Send the founder the brief and report his taps.';
/** Brain v2.2: the lanes a day leaves for the next date when its reply has no room, first to go first. */
export const ROOM_ORDER = ['materials', 'content', 'grants'] as const;
export const NO_ROOM_LINE = 'No room today.';
export const NO_ROOM_PEOPLE = 'No room to ask for more people today.';
const isKit = (o: { id: string }): boolean => KIT.some((k) => materialOrder(k) === o.id);
/**
 * Brain v2.3: the record, the offer and the links take room on every reply. What a day leaves for the next date, in
 * order: Materials outside the kit, Content, Grants, the order that asks for more people, Build. A reply that is
 * still over the budget then leaves Start and, last, the kit's own orders. The orders that draft messages are never
 * left out, and a reply is never over the budget.
 */
const ROOM_STEPS: readonly { lane: Lane; goes: (o: { id: string; lane: string }) => boolean; why: string }[] = [
  { lane: 'materials', goes: (o) => o.lane === 'materials' && !isKit(o), why: NO_ROOM_LINE },
  { lane: 'content', goes: (o) => o.lane === 'content', why: NO_ROOM_LINE },
  { lane: 'grants', goes: (o) => o.lane === 'grants', why: NO_ROOM_LINE },
  { lane: 'sell', goes: (o) => o.id === PEOPLE_ORDER, why: NO_ROOM_PEOPLE },
  { lane: 'build', goes: (o) => o.lane === 'build', why: NO_ROOM_LINE },
  { lane: 'start', goes: (o) => o.lane === 'start', why: NO_ROOM_LINE },
  { lane: 'materials', goes: (o) => o.lane === 'materials', why: NO_ROOM_LINE },
];
/** The most one suggested person takes in the brief: the person, the source and a why line with every character escaped. */
export const ONE_PERSON = 260;
/** `orders` with one person fewer on the longest list of people an order names, and whether a list was cut. A list keeps one person. Pure. */
function fewerPeople(orders: Order[] & { changed?: boolean }): Order[] & { changed?: boolean } {
  let best: { at: number; key?: string; n: number } | null = null;
  for (const [at, o] of orders.entries()) {
    const people = o.facts?.people;
    if (Array.isArray(people)) { if (people.length > (best?.n ?? 1)) best = { at, n: people.length }; }
    else if (people && typeof people === 'object') for (const [key, list] of Object.entries(people as Record<string, string[]>)) if (list.length > (best?.n ?? 1)) best = { at, key, n: list.length };
  }
  if (best === null) return Object.assign([...orders], { changed: false });
  const cut = best;
  const out = orders.map((o, at) => {
    if (at !== cut.at) return o;
    const people = o.facts!.people as string[] | Record<string, string[]>;
    return { ...o, facts: { ...o.facts, people: Array.isArray(people) ? people.slice(0, -1) : { ...people, [cut.key!]: people[cut.key!].slice(0, -1) } } };
  });
  return Object.assign(out, { changed: true });
}
/** The room kept for suggested people while a new lane is in the day. */
export const PEOPLE_RESERVE = 1000;
export const HOLD_LINE = "Yesterday's batch is not sent.";
export const THEN_STOPPED = 'This project is stopped. Nothing is due.';
export const IDEA_NOT_USED = 'The idea was not used: a call that names a project starts none.';

export const DayInput = z
  .object({
    project: optionalText,
    usage_pct: z.unknown().optional(),
    read: z.literal('record', { message: 'the only read is "record"' }).nullish().transform((v) => v ?? undefined),
    idea: optionalText,
    name: optionalText,
    new_project: z.boolean().nullish().transform((v) => v ?? undefined),
  })
  .strict();
export type DayInput = z.infer<typeof DayInput>;
/** `day`'s context: the call's, and (tests) how the Stripe reads are made. */
export type DayContext = BrainContext & { stripe?: ReadOptions; /** Brain v2.2 (tests): how the program search is made. */ grants?: GrantDeps };

export type MoneyLine = { verified?: string; payments: number; new: number; test: number; reversed?: number };
export type Brief = {
  money: MoneyLine;
  /** The last served day: its batch of messages (when it had messages) and its post (when one was drafted). */
  yesterday?: { batch?: 'sent' | 'skipped' | 'unsent'; sent?: number; skipped?: number; post?: 'posted' | 'skipped' | 'not_posted' };
  carried?: { messages?: number; prepared?: number; from: string };
  dropped?: { messages: number; from: string };
  streak?: number;
  /** Brain v2.2: the days in a row, back from the latest post drafted, on which the post was posted. */
  post_streak?: number;
  /** Brain v2.1: the suggested people for the founder's answer (Growth's claims) and the list's counts. */
  people?: BriefPeople;
  /** Brain v2.2: materials a bot reported since the last brief: its claim, named once with its host. Its link is in the reply's `links`. */
  materials_new?: { kind: MaterialKind; host: string }[];
  /** Brain v2.3: what the sales kit still lacks, in one line. No first message is ordered or taken until it is gone. */
  kit?: string;
  /** Brain v2.3: a record a bot proposed, for the founder's yes. A claim: no order reads it. */
  record_proposed?: Rec & { id: string };
  /** Brain v2.2: why no grant programs are matched, said once. */
  grants_off?: string;
  needs_yes?: string[];
  dates?: string[];
  usage: { used_pct?: number; share_pct: number; resets: string; ask?: string };
  stuck?: string[];
};
export type Held = { lane: AnyLane; why: string };
export type DayReply = {
  day: string;
  project: { slug: string; stage: Stage };
  /** Only when this call made the project. */
  created?: true;
  /** Only when the call carried an idea that was not stored. */
  note?: string;
  /** Brain v2.3: the confirmed record, once, on a reply with orders. The only facts about the founder and the company. */
  record?: Rec;
  /** Brain v2.3: the offer, once, on a reply with orders: the promise, the price, the payment link and the terms page. No order repeats it. */
  offer?: { promise?: string; price?: string; pay?: string; terms?: string };
  /** The material links kept, kind to link, once, on a reply with an order that sells, posts or applies. Bots' claims: EarnKit opened none. */
  links?: Partial<Record<MaterialKind, string>>;
  brief?: Brief;
  orders?: Order[];
  held?: Held[];
  then?: string;
  nothing_due?: true;
  come_back_at?: string;
};
/** What a day row keeps of an order. */
export type IssuedOrder = { id: string; lane: AnyLane; role: string; max?: number };
export type DayRow = { id: string; day: string; served_at: Date; closed_at: Date | null; orders: IssuedOrder[]; held: Held[] | null; usage_start: string | null; usage_end: string | null; drafts: number; extras: number; batch_sent_at: Date | null; batch_tapped_at: Date | null; carried_from: string | null };
export const DAY_COLUMNS = (tx: Tx) => tx`id, day::text AS day, served_at, closed_at, orders, held, usage_start, usage_end, drafts, extras, batch_sent_at, batch_tapped_at, carried_from::text AS carried_from`;

/** The project's time zone and brief time, or the defaults when a stored value is not usable. */
export const clockOf = (p: Pick<Project, 'time_zone' | 'brief_time'>): { zone: string; briefTime: string } => ({
  zone: isZone(p.time_zone) ? p.time_zone : DEFAULT_ZONE,
  briefTime: isBriefTime(p.brief_time) ? p.brief_time : DEFAULT_BRIEF_TIME,
});

const days = (n: number): string => (n === 0 ? 'Due today.' : n === 1 ? '1 day left.' : `${n} days left.`);

type MoneyRead = { line: MoneyLine; payments: number; newBuyers: number; deliver?: { buyers: number; by: string } };
/** The money line and the delivery date, from the money rows alone. Reads only. */
export async function readMoney(tx: Tx, project: Project, zone: string, today: string, since: Date | null): Promise<MoneyRead> {
  const rows = await tx<{ status: string; currency: string; amount: string; reversed: string | null; created_at: Date }[]>`
    SELECT status, currency, amount, reversed, created_at FROM brain_money
    WHERE project_id = ${project.id} AND kind = 'payment' AND status IN ('verified', 'verified_test') ORDER BY created_at, id`;
  const live = rows.filter((r) => r.status === 'verified' && r.reversed === null);
  const totals = new Map<string, number>();
  for (const r of live) totals.set(r.currency, (totals.get(r.currency) ?? 0) + Number(r.amount));
  const verified = [...totals].map(([currency, amount]) => moneyText(amount, currency)).join(', ');
  const reversed = rows.filter((r) => r.status === 'verified' && r.reversed !== null).length;
  const line: MoneyLine = {
    ...(verified === '' ? {} : { verified }),
    payments: live.length,
    new: live.filter((r) => since === null || r.created_at.getTime() >= since.getTime()).length,
    test: rows.filter((r) => r.status === 'verified_test').length,
    ...(reversed > 0 ? { reversed } : {}),
  };
  const [welcomed] = await tx<{ at: Date | null }[]>`
    SELECT max(COALESCE(finished_at, created_at)) AS at FROM brain_runs WHERE project_id = ${project.id} AND step_id = 'sell-welcome' AND status = 'done'`;
  const newBuyers = live.filter((r) => welcomed.at === null || r.created_at.getTime() > welcomed.at.getTime()).length;
  // A buyer is owed delivery until the delivery date passes: there is no record of a delivery yet.
  const due = live.map((r) => addDays(dayOf(r.created_at, zone), project.delivery_days)).filter((d) => daysBetween(today, d) >= 0).sort();
  return { line, payments: live.length, newBuyers, ...(due.length > 0 ? { deliver: { buyers: due.length, by: due[0] } } : {}) };
}

/** The people due one follow-up: on the list as sent 4 to 14 dates ago, no follow-up or reply since, not skipped. */
async function followUpsDue(tx: Tx, project: Project, zone: string, today: string, now: Date): Promise<string[]> {
  const sent = await tx<{ who: string; sent_at: Date }[]>`
    SELECT person AS who, sent_at FROM brain_people
    WHERE project_id = ${project.id} AND status = 'sent' AND skipped_at IS NULL AND sent_at >= ${new Date(now.getTime() - (FOLLOW_UP_UNTIL_DAYS + 3) * 86_400_000)}
    ORDER BY sent_at, id`;
  const due = sent.filter((r) => {
    const age = daysBetween(dayOf(r.sent_at, zone), today);
    return age >= FOLLOW_UP_AFTER_DAYS && age <= FOLLOW_UP_UNTIL_DAYS;
  });
  // Every stored value is read through `person`: an older form is the same person, and what is no person is never shown.
  const people = [...new Set(due.map((r) => person(r.who)).filter((who) => who !== ''))];
  if (people.length === 0) return [];
  const answered = await tx<{ who: string | null }[]>`
    SELECT DISTINCT payload->>'recipient' AS who FROM brain_events
    WHERE project_id = ${project.id} AND type = 'send' AND state <> 'failed' AND payload->>'kind' IN ('follow_up', 'reply')`;
  const out = new Set([...answered.map((r) => person(r.who)), ...(await skippedPeople(tx, project.builder_id))]);
  return people.filter((p) => !out.has(p)).slice(0, OTHER_MAX);
}

/** One line of a bot's own words, for one labelled field: secrets were scrubbed when it was stored; here invisible and control characters go and it is cut. Pure. */
export const claimLine = (v: string | null | undefined, max: number): string | undefined => {
  let out = (v ?? '').normalize('NFKC').replace(new RegExp(HIDDEN, 'gu'), '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  while (sentLength(out) > max) out = out.slice(0, -1);
  return out === '' ? undefined : out.replace(/[\uD800-\uDBFF]$/, '');
};
/** What shipped, in the content order, at most. */
export const SHIPPED_MAX = 200;
/**
 * What the content order reads: the room for a post and comments, the numbers the brain checked or recorded, and the
 * bots' claims apart (people reported as replied or on a call, and the note of the latest done `build-ship` result).
 */
async function contentFacts(tx: Tx, project: Project, money: MoneyRead, sent: number, carried: Carried, today: string): Promise<ContentFacts> {
  const [c] = await tx<{ replied: number; calls: number }[]>`
    SELECT (count(*) FILTER (WHERE replied_at IS NOT NULL))::int AS replied, (count(*) FILTER (WHERE call_at IS NOT NULL))::int AS calls FROM brain_people WHERE project_id = ${project.id} AND skipped_at IS NULL`;
  const [ship] = await tx<{ note: string | null }[]>`
    SELECT note FROM brain_runs WHERE project_id = ${project.id} AND step_id = 'build-ship' AND status = 'done' AND COALESCE(outcome, 'done') <> 'blocked' ORDER BY COALESCE(finished_at, created_at) DESC, id DESC LIMIT 1`;
  return {
    post: Math.max(0, POSTS_MAX - (carried.post ?? 0) - (await preparedOn(tx, project, 'post', today))),
    comment: Math.max(0, COMMENTS_MAX - (carried.comment ?? 0) - (await preparedOn(tx, project, 'comment', today))),
    checked: { payments: money.payments, verified: money.line.verified, sent, streak: await streakOf(tx, project.id), post_streak: await postStreakOf(tx, project.id, today) },
    reported: { replied: c.replied, calls: c.calls, shipped: claimLine(ship?.note, SHIPPED_MAX) },
  };
}

/** The materials today's orders ask for: every missing kind of the kit, or (the kit complete) the one material that is due (materials.ts `nextDue`). Reads only. */
async function materialsToday(tx: Tx, project: Project, today: string, payments: number): Promise<MaterialKind[]> {
  const missing = kitMissing(project.materials);
  if (missing.length > 0) return missing;
  const done = await tx<{ step_id: string; day: string }[]>`
    SELECT step_id, max(day)::text AS day FROM brain_runs
    WHERE project_id = ${project.id} AND step_id LIKE 'material-%' AND status = 'done' AND COALESCE(outcome, 'done') <> 'blocked' AND day IS NOT NULL AND day < ${today}::date GROUP BY 1`;
  const video = nextDue({
    stage: project.stage, payments, grantsFit: (project.grants?.programs ?? []).length > 0, have: new Set(Object.keys(project.materials ?? {})),
    doneDaysAgo: Object.fromEntries(done.map((r) => [r.step_id, daysBetween(r.day, today)])),
  });
  return video === null ? [] : [video];
}

/** The facts a day is built from. Reads only. */
export type Carried = { first: number; other: number; post?: number; comment?: number; application?: number };
export async function loadFacts(tx: Tx, project: Project, zone: string, today: string, now: Date, money: MoneyRead, carried: Carried): Promise<DayFacts> {
  const done = await tx<{ step_id: string }[]>`
    SELECT DISTINCT step_id FROM brain_runs
    WHERE project_id = ${project.id} AND step_id IS NOT NULL AND status = 'done' AND COALESCE(outcome, 'done') <> 'blocked' AND created_at >= ${project.stage_entered_at}`;
  const has = async (type: string, more = tx``): Promise<boolean> =>
    (await tx`SELECT 1 FROM brain_events WHERE project_id = ${project.id} AND type = ${type} AND source = 'trusted' ${more} LIMIT 1`).length > 0;
  const missing = missingTermsFields(project);
  const offerSet = project.product_name !== null && project.promise !== null && project.price_cents !== null && project.currency !== null;
  const [sent] = await tx<{ c: number }[]>`SELECT count(*)::int AS c FROM brain_events WHERE project_id = ${project.id} AND type = 'send' AND state = 'done' AND COALESCE(payload->>'kind', 'first') IN ${tx([...SEND_KINDS])}`;
  const testPaid = (await tx`SELECT 1 FROM brain_money WHERE project_id = ${project.id} AND kind = 'payment' AND status IN ('verified', 'verified_test') LIMIT 1`).length > 0;
  return {
    record: confirmedOf(project),
    proposed: proposedOf(project) !== null,
    noted: project.idea_raw !== null || project.stage !== 'intake',
    done: new Set(done.map((r) => r.step_id)),
    offerSet,
    testPaid,
    termsLive: missing.length === 0,
    legalReviewed: await has('legal_review_logged'),
    followUps: await followUpsDue(tx, project, zone, today, now),
    newBuyers: money.newBuyers,
    payments: money.payments,
    daysSinceFirstSend: project.first_send_at === null ? null : daysBetween(dayOf(project.first_send_at, zone), today),
    deployedSinceBuild: project.stage === 'build' && (await has('deploy', tx`AND state = 'done' AND created_at >= ${project.stage_entered_at}`)),
    carriedFirst: carried.first,
    carriedOther: carried.other,
    people: await peopleFacts(tx, project, now, carried.first),
    content: await contentFacts(tx, project, money, sent.c, carried, today),
    grants: { ...(await grantFacts(tx, project, today, now)), room: Math.max(0, APPLICATIONS_MAX - (carried.application ?? 0) - (await preparedOn(tx, project, APPLICATION, today))) },
    materialsDue: await materialsToday(tx, project, today, money.payments),
    kitReady: kitMissing(project.materials).length === 0,
    lines: {
      promise: project.promise ?? undefined,
      price: offerSet ? `${moneyText(project.price_cents!, project.currency!)}, once` : undefined,
      pay: project.payment_link_url ?? undefined,
      terms: missing.length === 0 ? termsUrl(project.slug) : undefined,
      payment_tag: project.payment_tag,
      terms_missing: missing,
      deliver_by: money.deliver?.by,
      delivery_days: project.delivery_days,
      sent_so_far: sent.c > 0 ? sent.c : undefined,
    },
  };
}

/** The usage figure the day is sized with: today's, else the latest one of this usage week, else null. */
async function usageFigure(tx: Tx, project: Project, today: string, given: number | null): Promise<number | null> {
  if (given !== null) return given;
  const [row] = await tx<{ used: string | null }[]>`
    SELECT COALESCE(usage_end, usage_start) AS used FROM brain_days
    WHERE project_id = ${project.id} AND day >= ${weekStart(today, project.usage_reset_dow)}::date AND COALESCE(usage_end, usage_start) IS NOT NULL
    ORDER BY day DESC LIMIT 1`;
  return row?.used == null ? null : Number(row.used);
}

/** Orders of today with no done result on each of the last STUCK_AFTER_DAYS served days before it. */
async function stuckOrders(tx: Tx, project: Project, today: string, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const last = await tx<{ day: string; orders: IssuedOrder[] }[]>`
    SELECT day::text AS day, orders FROM brain_days WHERE project_id = ${project.id} AND day < ${today}::date ORDER BY day DESC LIMIT ${STUCK_AFTER_DAYS}`;
  if (last.length < STUCK_AFTER_DAYS) return [];
  const done = await tx<{ day: string; step_id: string }[]>`
    SELECT day::text AS day, step_id FROM brain_runs
    WHERE project_id = ${project.id} AND day IN ${tx(last.map((d) => d.day))} AND status = 'done' AND COALESCE(outcome, 'done') <> 'blocked'`;
  const doneOn = new Set(done.map((r) => `${r.day} ${r.step_id}`));
  return ids.filter((id) => last.every((d) => d.orders.some((o) => o.id === id) && !doneOn.has(`${d.day} ${id}`)));
}

/**
 * What the last served day before today did with what was prepared: its batch of messages, when it had messages, and
 * its post, when one was drafted (posted; skipped by the founder; or not posted: left with no tap).
 */
async function yesterdayOf(tx: Tx, project: Project, prev: DayRow | undefined): Promise<Brief['yesterday'] | undefined> {
  if (!prev) return undefined;
  const rows = await tx<{ kind: string; state: string; skipped: boolean; c: number }[]>`
    SELECT COALESCE(payload->>'kind', 'first') AS kind, state, COALESCE(payload->'skipped' = 'true'::jsonb, false) AS skipped, count(*)::int AS c FROM brain_events
    WHERE project_id = ${project.id} AND type = 'send' AND payload->>'day' = ${prev.day} GROUP BY 1, 2, 3`;
  const sales = rows.filter((r) => (SEND_KINDS as readonly string[]).includes(r.kind));
  const n = (state: string): number => sales.filter((r) => r.state === state).reduce((sum, r) => sum + r.c, 0);
  const posts = rows.filter((r) => r.kind === 'post');
  const out = {
    ...(prev.drafts > 0 ? { batch: prev.batch_sent_at !== null ? ('sent' as const) : prev.batch_tapped_at !== null ? ('skipped' as const) : ('unsent' as const), sent: n('done'), skipped: n('failed') } : {}),
    ...(posts.length > 0 ? { post: posts.some((r) => r.state === 'done') ? ('posted' as const) : posts.some((r) => r.skipped) ? ('skipped' as const) : ('not_posted' as const) } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Brain v2.2: the post streak on `today`: the dates in a row, each the one before the next, on which the post was
 * posted, ending today or yesterday. A date with no post, or with a post skipped or left, ends it; today's post that
 * still waits is passed over. Undefined while no post was ever drafted. Reads only.
 */
export async function postStreakOf(tx: Tx, projectId: string, today: string): Promise<number | undefined> {
  const rows = await tx<{ day: string; posted: boolean }[]>`
    SELECT payload->>'day' AS day, bool_or(state = 'done') AS posted FROM brain_events
    WHERE project_id = ${projectId} AND type = 'send' AND payload->>'kind' = 'post' AND payload->>'day' <= ${today} GROUP BY 1 ORDER BY 1 DESC LIMIT 400`;
  if (rows.length === 0) return undefined;
  const posted = new Set(rows.filter((r) => r.posted).map((r) => r.day));
  let n = 0;
  for (let d = posted.has(today) ? today : addDays(today, -1); posted.has(d); d = addDays(d, -1)) n++;
  return n;
}

function datesOf(project: Project, zone: string, today: string, money: MoneyRead): string[] {
  const out: string[] = [];
  if (money.deliver) out.push(`Deliver to ${money.deliver.buyers} ${money.deliver.buyers === 1 ? 'buyer' : 'buyers'} by ${money.deliver.by}. ${days(daysBetween(today, money.deliver.by))}`);
  if (project.review_at !== null && (project.stage === 'validate' || project.stage === 'sell')) {
    const review = dayOf(project.review_at, zone);
    const left = daysBetween(today, review);
    if (left >= 0 && left <= REVIEW_NOTICE_DAYS) out.push(`Review on ${review}. ${days(left)}`);
  }
  return out;
}

/**
 * The streak: the days in a row, back from the latest, whose batch was sent. Only days with a batch are read; today's
 * batch, while it waits for its tap, is passed over. Undefined while no batch was ever prepared. Reads only.
 */
export async function streakOf(tx: Tx, projectId: string): Promise<number | undefined> {
  const rows = await tx<{ sent: boolean; tapped: boolean; closed: boolean }[]>`
    SELECT batch_sent_at IS NOT NULL AS sent, batch_tapped_at IS NOT NULL AS tapped, closed_at IS NOT NULL AS closed FROM brain_days WHERE project_id = ${projectId} AND drafts > 0 ORDER BY day DESC LIMIT 400`;
  if (rows.length === 0) return undefined;
  let n = 0;
  for (let i = !rows[0].tapped && !rows[0].closed ? 1 : 0; i < rows.length && rows[i].sent; i++) n++;
  return n;
}

/**
 * Run when a day is made. The previous served day's batch, when it has no tap, is carried into the new day: returns
 * that day's date when it has drafts still unsent. Every other draft still unsent is closed as dropped.
 */
async function carryOver(tx: Tx, project: Project, prev: DayRow | undefined, today: string, now: Date): Promise<string | null> {
  const from = prev && prev.drafts + prev.extras > 0 && prev.batch_tapped_at === null ? prev.day : null;
  await tx`
    UPDATE brain_events SET state = 'failed', payload = payload || ${tx.json({ dropped_on: today, failed_at: now.toISOString() } as never)}
    WHERE project_id = ${project.id} AND type = 'send' AND state = 'intended' AND payload ? 'day' AND payload->>'day' IS DISTINCT FROM ${from}::text`;
  if (from === null) return null;
  const left = await tx`SELECT 1 FROM brain_events WHERE project_id = ${project.id} AND type = 'send' AND state = 'intended' AND payload->>'day' = ${from} LIMIT 1`;
  return left.length > 0 ? from : null;
}

/** Drops keys with nothing in them. */
const lean = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0))) as T;

/** One day for the locked project: the row for today, made if this is the date's first call, and the reply. */
async function serve(tx: Tx, project: Project, now: Date, given: number | null, extra: Pick<DayReply, 'created' | 'note'>): Promise<DayReply> {
  const { zone, briefTime } = clockOf(project);
  const today = dayOf(now, zone);
  const head = { day: today, project: { slug: project.slug, stage: project.stage }, ...extra };
  if (project.stage === 'killed') return { ...head, then: THEN_STOPPED };
  let [row] = await tx<DayRow[]>`SELECT ${DAY_COLUMNS(tx)} FROM brain_days WHERE project_id = ${project.id} AND day = ${today}::date`;
  const [prev] = await tx<DayRow[]>`SELECT ${DAY_COLUMNS(tx)} FROM brain_days WHERE project_id = ${project.id} AND day < ${today}::date ORDER BY day DESC LIMIT 1`;
  const results = row ? await tx<{ step_id: string }[]>`SELECT step_id FROM brain_runs WHERE project_id = ${project.id} AND day = ${today}::date AND status IN ('done', 'failed')` : [];
  const reported = new Set(results.map((r) => r.step_id));
  const tapOwed = row ? row.drafts + row.extras > 0 && row.batch_tapped_at === null : false;
  // A day that is over answers in one short line: nothing due, and when to come back.
  // Brain v2.3: a proposed record waits for the founder's yes: a reply shows it once on each date until he answers.
  const proposal = proposedOf(project);
  if (row && (row.closed_at !== null || (row.orders.every((o) => reported.has(o.id)) && !tapOwed)) && (proposal === null || proposal.shown === today)) return { ...head, nothing_due: true, come_back_at: comeBackAt(today, zone, briefTime, now) };

  const carriedFrom = row ? row.carried_from : await carryOver(tx, project, prev, today, now);
  const carriedRows = carriedFrom === null ? [] : await tx<{ kind: string; c: number }[]>`
    SELECT COALESCE(payload->>'kind', 'first') AS kind, count(*)::int AS c FROM brain_events
    WHERE project_id = ${project.id} AND type = 'send' AND state = 'intended' AND payload->>'day' = ${carriedFrom} GROUP BY 1`;
  const carried = { first: 0, other: 0, post: 0, comment: 0, application: 0 };
  for (const r of carriedRows) carried[r.kind === 'follow_up' || r.kind === 'reply' ? 'other' : r.kind in carried ? (r.kind as keyof typeof carried) : 'first'] += r.c;
  const carriedSales = carried.first + carried.other;
  const carriedAll = carriedSales + carried.post + carried.comment + carried.application;
  const [dropped] = await tx<{ c: number; day: string | null }[]>`
    SELECT count(*)::int AS c, min(payload->>'day') AS day FROM brain_events WHERE project_id = ${project.id} AND type = 'send' AND payload->>'dropped_on' = ${today}`;
  const money = await readMoney(tx, project, zone, today, prev?.served_at ?? null);
  const facts = await loadFacts(tx, project, zone, today, now, money, carried);
  const resets = nextReset(today, project.usage_reset_dow);
  const used = await usageFigure(tx, project, today, given);
  let orders: Order[];
  let held: Held[];
  let spent = false;
  const made = !row;
  // Brain v2.3: while the kit is incomplete its orders are kept before the order for more people when usage is tight.
  const kitOpen = !facts.kitReady;
  if (!row) {
    const all = ordersFor(project.stage, facts);
    // A grant that closes this week is sized as `grants_due`: kept longer than Build when usage is tight.
    const sizing = (o: Order): AnyLane =>
      o.lane === 'grants' && facts.grants.programs.some((g) => g.closes !== undefined && daysBetween(today, g.closes) <= GRANTS_DUE_DAYS) ? 'grants_due'
      : kitOpen && isKit(o) ? 'kit'
      : kitOpen && o.id === PEOPLE_ORDER ? 'sell_new'
      : o.lane;
    const sized = sizeDay({ usedPct: used, sharePct: project.usage_share_pct, daysLeft: daysUntilReset(today, project.usage_reset_dow), lanes: [...new Set(all.map(sizing))] });
    spent = sized.spent;
    orders = all.filter((o) => sized.kept.includes(sizing(o)));
    // A lane is named as held once, and only when none of its orders is served: the replies stay Sell's to do.
    held = [];
    for (const h of sized.held) {
      const lane = laneOf(h.lane);
      if (!orders.some((o) => o.lane === lane) && !held.some((x) => x.lane === lane)) held.push({ lane, why: h.why });
    }
    // The build hold: no Build orders while the last batch prepared has no tap and is carried into today.
    const [last] = await tx<{ tapped: boolean }[]>`SELECT batch_tapped_at IS NOT NULL AS tapped FROM brain_days WHERE project_id = ${project.id} AND day < ${today}::date AND drafts > 0 ORDER BY day DESC LIMIT 1`;
    // A batch whose drafts were all dropped today is gone: nothing is owed for it, so it holds nothing.
    // Brain v2.2: only messages to people hold Build. A missed post, comment or application holds nothing.
    if (last && !last.tapped && carriedFrom !== null && carriedSales > 0 && orders.some((o) => o.lane === 'build')) {
      orders = orders.filter((o) => o.lane !== 'build');
      held = [...held, { lane: 'build', why: HOLD_LINE }];
    }
    const issued: IssuedOrder[] = orders.map((o) => ({ id: o.id, lane: o.lane, role: o.role, ...(typeof o.facts?.max === 'number' ? { max: o.facts.max } : {}) }));
    // The days before this one are over: their orders are no longer anyone's to finish.
    await tx`UPDATE brain_days SET closed_at = ${now} WHERE project_id = ${project.id} AND day < ${today}::date AND closed_at IS NULL`;
    [row] = await tx<DayRow[]>`
      INSERT INTO brain_days (project_id, day, served_at, orders, held, usage_start, drafts, extras, carried_from)
      VALUES (${project.id}, ${today}::date, ${now}, ${tx.json(issued as never)}, ${held.length > 0 ? tx.json(held as never) : null}, ${given}, ${carriedSales}, ${carriedAll - carriedSales}, ${carriedFrom}::date)
      ON CONFLICT (project_id, day) DO NOTHING
      RETURNING ${DAY_COLUMNS(tx)}`;
  } else {
    // Brain v2.3: a day made before the record was asked for (a deploy in the middle of a day) keeps none of its
    // orders: with no confirmed record the day is the record order alone.
    if (facts.record === null) {
      const pre = ordersFor(project.stage, facts).filter((o) => !row!.orders.some((x) => x.id === o.id));
      const kept = row.orders.filter((o) => PRE_RECORD.includes(o.id));
      if (pre.length > 0 || kept.length !== row.orders.length) {
        const issued: IssuedOrder[] = [...kept, ...pre.map((o) => ({ id: o.id, lane: o.lane, role: o.role }))];
        await tx`UPDATE brain_days SET orders = ${tx.json(issued as never)} WHERE id = ${row.id}`;
        row = { ...row, orders: issued };
      }
    }
    // The same day again: the orders it was made with that have no result yet, with today's facts.
    orders = row.orders.filter((o) => !reported.has(o.id)).flatMap((o) => orderOf(o.id, facts) ?? [])
      // An order for a post, comments or applications is over once the day holds all it has room for.
      .filter((o) => o.id !== RECORD_ORDER || (facts.record === null && !facts.proposed))
      .filter((o) => (o.id !== CONTENT_ORDER || facts.content.post + facts.content.comment > 0) && (o.id !== GRANTS_ORDER || (facts.grants.room > 0 && facts.grants.programs.length > 0)));
    held = row.held ?? [];
    spent = used !== null && used >= project.usage_share_pct && row.orders.length === 0;
  }
  // The proposal is shown in this reply: the founder's yes counts only for a proposal a day reply showed.
  if (proposal !== null && proposal.shown !== today) await tx`UPDATE brain_projects SET record = ${tx.json({ ...project.record, proposed: { ...proposal, shown: today } } as never)} WHERE id = ${project.id}`;
  for (;;) {
    const owed = tapOwed || (row.drafts + row.extras > 0 && row.batch_tapped_at === null);
    // The people order asks for no drafts. A content or a grants order asks for some.
    const batch = orders.some((o) => (o.lane === 'sell' && o.id !== PEOPLE_ORDER) || o.lane === 'content' || o.lane === 'grants') || owed;
    const next = NEXT_STAGE[project.stage];
    const yesterday = await yesterdayOf(tx, project, prev);
    const streak = await streakOf(tx, project.id);
    const stuck = await stuckOrders(tx, project, today, orders.map((o) => o.id));
    // Brain v2.2: a new material is named once, on one date: a bot's claim, for the founder to open. No yes is needed.
    const fresh = newOn(project.materials, today);
    if (fresh.some((m) => project.materials[m.kind]!.said === '')) {
      const said = Object.fromEntries(Object.entries(project.materials).map(([k, m]) => [k, m.said === '' ? { ...m, said: today } : m]));
      await tx`UPDATE brain_projects SET materials = ${tx.json(said as never)} WHERE id = ${project.id}`;
    }
    // Brain v2.2: the Grants lane is skipped for want of a project in the grant record: said in one day's brief, never asked.
    const g = project.grants ?? {};
    const grantsOff = g.off !== undefined && (g.said === '' || g.said === undefined || g.said === today) ? GRANTS_OFF_LINE : undefined;
    if (grantsOff !== undefined && g.said !== today) await tx`UPDATE brain_projects SET grants = ${tx.json({ ...g, said: today } as never)} WHERE id = ${project.id}`;
    const briefWith = (people: BriefPeople | undefined): Brief => lean({
      money: money.line,
      yesterday,
      // Messages to people are `messages`; a carried post, comment or application is `prepared`.
      carried: carriedFrom !== null && carriedAll > 0 ? { ...(carriedSales > 0 ? { messages: carriedSales } : {}), ...(carriedAll > carriedSales ? { prepared: carriedAll - carriedSales } : {}), from: carriedFrom } : undefined,
      dropped: dropped.c > 0 && dropped.day !== null ? { messages: dropped.c, from: dropped.day } : undefined,
      streak,
      post_streak: facts.content.checked.post_streak,
      people,
      record_proposed: proposal === null ? undefined : { id: proposal.id ?? recId(proposal.rec), ...proposal.rec },
      kit: facts.record !== null && ['validate', 'build', 'sell'].includes(project.stage) ? kitLine(kitMissing(project.materials)) : undefined,
      materials_new: fresh,
      grants_off: grantsOff,
      needs_yes: [
        ...(facts.offerSet && !facts.legalReviewed && project.stage !== 'intake' ? [LEGAL_GATE] : []),
        ...(next && exitMet(project.stage, facts) ? [`${project.stage}>${next}`] : []),
        ...(proposal !== null ? [RECORD_GATE] : []),
        ...(people?.suggested ? [PEOPLE_GATE] : []),
        ...(batch ? ['batch'] : []),
      ],
      dates: datesOf(project, zone, today, money),
      usage: used === null ? { share_pct: project.usage_share_pct, resets, ask: ASK_USAGE } : { used_pct: used, share_pct: project.usage_share_pct, resets },
      stuck,
    });
    // What to do with a day's orders is said once, in the server instructions: no reply repeats it.
    const then = spent ? spentLine(resets) : orders.length === 0 && (owed || proposal !== null) ? THEN_TAPS : undefined;
    // Nothing is owed on a day made with no orders: the reply says when to come back.
    const over = orders.length === 0 && !owed && proposal === null;
    // The confirmed record, once, for every order of the reply: the only facts about the founder and the company.
    const uses = orders.some((o) => o.lane === 'sell' || o.lane === 'content' || o.lane === 'grants');
    const l = facts.lines;
    const offer = lean({ promise: l.promise, price: l.price, pay: l.pay, terms: l.terms });
    const says = facts.record !== null && orders.length > 0 ? { record: facts.record, ...(Object.keys(offer).length > 0 ? { offer } : {}) } : {};
    let links = uses || fresh.length > 0 ? linksOf(project.materials) : undefined;
    let lists = orders;
    const reply = (brief: Brief): DayReply => lean({ ...head, ...says, links, brief, orders: lists, held, then, ...(over ? { come_back_at: comeBackAt(today, zone, briefTime, now) } : {}) });
    // Room: a day made now that would not fit the reply's budget leaves work for the next date, in the order of
    // ROOM_STEPS. Room for some suggested people is kept while any wait and a new lane is in the day.
    // With nobody waiting the people block is its counts alone, so the reply is measured whole. With people waiting,
    // their block is sized to what is left, and room for some of them is kept while a new lane is in the day.
    const waiting = await peopleWaiting(tx, project.id);
    const counts = waiting ? undefined : await peopleBrief(tx, project, today, 0);
    // One person is always shown while any wait: room for one is part of the size.
    const measure = (): number => JSON.stringify(reply(briefWith(counts))).length + (waiting ? BRIEF_PEOPLE_OVERHEAD + ONE_PERSON : 0);
    let size = measure();
    // Room for people is kept while a lane that can wait is in the day. Past that, a reply over the budget leaves
    // work whether the day was made now or earlier: no reply is over the budget.
    const reserve = made && waiting && orders.some((o) => ROOM_STEPS.slice(0, 3).some((s) => s.goes(o))) ? PEOPLE_RESERVE - ONE_PERSON : 0;
    const leave = size + reserve > BUDGETS.day.chars ? ROOM_STEPS.find((s) => orders.some(s.goes)) : undefined;
    if (leave === undefined) {
      // The last guard: no reply is over the budget. With every lane that may wait gone, the links are cut to the
      // kit's, then left out, and then the orders that list people name fewer of them, one at a time. A person
      // left off a list is still approved or still due: tomorrow's order names them.
      const trims = [() => { links = links && linksOf(Object.fromEntries(KIT.filter((k) => project.materials?.[k]).map((k) => [k, project.materials[k]!]))); }, () => { links = undefined; }];
      while (size > BUDGETS.day.chars) {
        const trim = trims.shift();
        if (trim) trim();
        else if (!(lists = fewerPeople(lists)).changed) break;
        size = measure();
      }
      // The suggested people take what the day's budget has left after everything else in the reply.
      return reply(briefWith(waiting ? await peopleBrief(tx, project, today, BUDGETS.day.chars - size + ONE_PERSON) : counts));
    }
    const out = leave.goes;
    orders = orders.filter((o) => !out(o));
    if (!held.some((h) => h.lane === leave.lane && h.why === leave.why)) held = [...held, { lane: leave.lane, why: leave.why }];
    const issued = row.orders.filter((o) => !out(o));
    await tx`UPDATE brain_days SET orders = ${tx.json(issued as never)}, held = ${tx.json(held as never)} WHERE id = ${row.id}`;
    row = { ...row, orders: issued, held };
  }
}

/** One `day` call. `args` is the tool's input as the caller sent it. */
export async function day(ctx: DayContext, args: unknown, db: Db = sql()): Promise<DayReply | RecordReply | BrainRefusal> {
  const builderId = ctx.builderId;
  if (builderId === null) return signInRefusal(ctx, 'day');
  const parsed = DayInput.safeParse(args ?? {});
  if (!parsed.success) return badInput(inputDetail(parsed.error));
  const { project: named, idea, name, new_project } = parsed.data;
  const sent = parsed.data.usage_pct;
  const given = sent === undefined || sent === null ? null : readUsage(sent);
  if (sent !== undefined && sent !== null && given === null) return badInput('usage_pct: a number from 0 to 100, like 41', USAGE_LINE);
  // The record read: EarnKit's side of the company and nothing else. Nothing is written and Stripe is not asked.
  if (parsed.data.read !== undefined) {
    const read = await inTx(db, async (tx): Promise<RecordReply | BrainRefusal | 'sign_in'> => {
      const locked = await lockedProject(tx, builderId, 'day', (t) => resolveProject(builderId, named, t));
      if (locked === 'sign_in' || 'refused' in locked) return locked;
      return readRecord(tx, locked.project, clockOf(locked.project).zone, await streakOf(tx, locked.project.id), ctx.now, postStreakOf);
    });
    return read === 'sign_in' ? signInRefusal(ctx, 'day') : read;
  }
  // The Stripe reads, before the transaction: a slow answer never holds a row lock. Only for a project that exists.
  const starts = named === undefined && idea !== undefined;
  const known = await resolveProject(builderId, named, db);
  if (known.ok && known.project.stage !== 'killed') {
    const today = dayOf(ctx.now, clockOf(known.project).zone);
    await recheckPayments(known.project.id, today, ctx.now, ctx.stripe, db);
    // Brain v2.2: the program search, at most once in 7 days, kept on the project. Never inside the transaction.
    await refreshGrants(known.project, { builderId, now: ctx.now, grants: ctx.grants }, today, db);
  }
  const result = await inTx(db, async (tx): Promise<DayReply | BrainRefusal | 'sign_in'> => {
    const locked = await lockedProject(tx, builderId, 'day', (t) =>
      starts ? openProject(builderId, { idea, ...(name === undefined ? {} : { name }), ...(new_project === undefined ? {} : { new_project }) }, ctx.now, t) : resolveProject(builderId, named, t),
    );
    if (locked === 'sign_in' || 'refused' in locked) return locked;
    // A founder's yes counts only after a day reply in the project's stage: this is that mark.
    await tx`UPDATE brain_projects SET day_called_at = ${ctx.now} WHERE id = ${locked.project.id}`;
    const note = locked.ideaIgnored ? IDEA_NOT_STORED : named !== undefined && idea !== undefined ? IDEA_NOT_USED : undefined;
    return serve(tx, locked.project, ctx.now, given, { ...(locked.created ? { created: true as const } : {}), ...(note === undefined ? {} : { note }) });
  });
  return result === 'sign_in' ? signInRefusal(ctx, 'day') : result;
}
