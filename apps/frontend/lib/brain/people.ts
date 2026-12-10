/**
 * Brain v2.1: people. The founder's list, kept by EarnKit: one row in `brain_people` per project per person, in the
 * one form a person is compared in (guards.ts `person`). Growth fills it, the founder answers in Chief's chat, and
 * every later fact about the person lands on the same row. There is one concept, a person: the skip mark, the
 * approval, the draft, the send, the reply, the call and the payment are all on the row.
 *
 * The status only moves forward, each step on a fact the brain recorded or on a claim it labels as one:
 * - suggested: Growth's claim (`report.people`): person, channel, source, known (warm or cold) and one why line.
 *   Taken only when the day issued the people order, within the day's `max` and the cap of unanswered suggestions.
 *   A person who wrote in first is suggested with the source `inbound` and shown first.
 * - approved: the founder's tap for the gate `people`. Only for a person of this project who is suggested and was
 *   shown in a `day` reply (`shown_on`). The row keeps the report call that carried the tap: a batch tap in that
 *   same call is refused for the person, so the approval and its use are never one call.
 * - drafted: a first draft was stored (`drafted_at`). It may be stored while the person is still suggested, so the
 *   founder approves and sends in one answer; the status says drafted only once the person is approved. A skip
 *   drops the draft. sent: the batch tap recorded a send, and only for a person approved in an earlier report.
 * - replied, call: Growth's claims (`person_status`), for a person who was sent a message. Shown as "reported".
 *   A reply is drafted only for a person reported as replied in an earlier report.
 * - paid: `person_status` with the Stripe id of a verified live payment row of this project that is not reversed and
 *   is matched to no other person. The amount shown is read from that money row. Who paid is Growth's claim.
 * A skip (`skipped_at`) is the founder's and is final: it holds for the person in every project of the founder
 * (guards.ts `skippedPeople`), and no approval, suggestion or draft brings the person back.
 *
 * The why line is a bot's words about a stranger: secrets scrubbed, one line, cut to WHY_MAX. It is shown in one
 * place only, the `why` of a suggested person in the day's brief, and never in an order.
 */
import type postgres from 'postgres';
import { z } from 'zod';
import { scrubSecrets } from '../v5/secrets';
import { inputDetail } from '../v5/tool-input';
import { BAD_PERSON, FIRST_SENDS_PER_DAY, INVISIBLE, MARKED_SKIP, REPORTED_STATUSES, doneIn24h, legacyPerson, person, skippedPeople } from './guards';
import { DRAFT_CHANNELS, FIRST_MAX, INBOUND, PEOPLE_ORDER, PEOPLE_SOURCES, SUGGESTED_DRAFTS_MAX, SUGGEST_PER_DAY, SUGGEST_SOURCES, UNANSWERED_MAX, moneyText, type PeopleFacts } from './orders';
import type { Project } from './projects';

type Tx = postgres.TransactionSql;
export const KNOWN = ['warm', 'cold'] as const;
export const STATUSES = ['suggested', 'approved', 'drafted', 'sent', 'replied', 'call', 'paid'] as const;
export type Status = (typeof STATUSES)[number];
export const WHY_MAX = 90;
/** The gate of the founder's answer on the suggested people. */
export const PEOPLE_GATE = 'people';
/** Suggested people in one day's brief, at most, and the characters they may take together. */
export const BRIEF_PEOPLE_MAX = 10;
export const BRIEF_PEOPLE_CHARS = 1400;
/** What the rest of the people block and its place in `needs_yes` may take beside the suggested people. */
export const BRIEF_PEOPLE_OVERHEAD = 150;
/** People named in the record read, at most. */
export const RECORD_PEOPLE_MAX = 60;
/** The characters the named people of the record read may take together. */
export const RECORD_PEOPLE_CHARS = 2500;
/** A source marked as not readable counts as cleared after this many days: the order asks for it again. */
export const SOURCE_OFF_DAYS = 7;

export const NO_PEOPLE_ORDER = 'the day issued no order for people';
export const SOURCE_OFF = 'this source is marked as not readable';
export const dayFull = (max: number): string => `the day asked for at most ${max} people`;
export const LIST_FULL = `${UNANSWERED_MAX} suggested people already wait for the founder's answer`;
export const NOT_SUGGESTED = 'not a suggested person shown in a day reply of this project';
export const NOT_LISTED = 'a first message is drafted only for a suggested or approved person';
export const NOT_APPROVED = 'the founder has not approved this person';
export const APPROVED_NOW = 'this person was approved in this report: report the batch in the next report';
export const SUGGESTED_DRAFTS_FULL = `${SUGGESTED_DRAFTS_MAX} first drafts already wait for people the founder has not answered on`;
export const NO_INBOUND_ORDER = 'the day issued no Sell order';
export const ONE_FIRST = 'this person already has a first message';
export const NOT_SENT = 'a follow-up goes to a person who was sent a first message';
export const REPLY_NOT_SENT = 'a reply goes to a person reported as replied in an earlier report. A person who wrote in first is suggested with source inbound';
export const ONE_REPLY = 'a reply to this person already waits in a batch';
export const ONE_SOURCE = 'one source_unreadable in a report';
export const NOT_REACHED = 'replied and call are for a person who was sent a message';
export const NO_VERIFIED_PAYMENT = 'paid needs stripe_id: a verified live payment recorded on this project that still counts. Report payment_reported first';
export const PAYMENT_TAKEN = 'this payment is already matched to another person';
export const ALREADY_PAID = 'this person is already matched to a payment';

/** A why line as it is stored: secrets scrubbed, on one line, at most WHY_MAX characters. '' when there is none. Pure. */
export function whyLine(v: unknown): string {
  if (typeof v !== 'string') return '';
  const clean = String(scrubSecrets(v).value).replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  const out = clean.slice(0, WHY_MAX);
  return (/[\uD800-\uDBFF]$/.test(out) ? out.slice(0, -1) : out).trim();
}

const SuggestionInput = z
  .object({ person: z.string().min(1).max(400), channel: z.enum(DRAFT_CHANNELS), source: z.enum(SUGGEST_SOURCES), known: z.enum(KNOWN), why: z.string().min(1).max(1000) })
  .strict();

export type PersonRow = {
  id: string; person: string; status: Status; channel: string | null; source: string | null; known: string | null; why: string | null;
  shown_on: string | null; approved_at: Date | null; approved_call: string | null; drafted_at: Date | null; replied_at: Date | null; replied_call: string | null; sent_at: Date | null; skipped_at: Date | null; money_id: string | null;
};
const COLUMNS = (tx: Tx) => tx`id, person, status, channel, source, known, why, shown_on::text AS shown_on, approved_at, approved_call, drafted_at, replied_at, replied_call, sent_at, skipped_at, money_id`;
/** One person of one project, or undefined. Never another project's row. Reads only. */
export async function personRow(tx: Tx, projectId: string, who: string): Promise<PersonRow | undefined> {
  const [row] = await tx<PersonRow[]>`SELECT ${COLUMNS(tx)} FROM brain_people WHERE project_id = ${projectId} AND person = ${who}`;
  return row;
}
/** Suggested people with no answer yet. A row made by a skip alone has no source and is not one. */
const WAITING = (tx: Tx) => tx`p.status = 'suggested' AND p.skipped_at IS NULL AND p.source IS NOT NULL`;
/** The sources marked as not readable that still count on `date`: a mark older than SOURCE_OFF_DAYS is cleared. Pure. */
export function sourcesOff(off: Record<string, string> | null | undefined, date: string): string[] {
  const since = new Date(Date.parse(`${date}T00:00:00Z`) - SOURCE_OFF_DAYS * 86_400_000).toISOString().slice(0, 10);
  return Object.entries(off ?? {}).filter(([, on]) => on === '' || on > since).map(([s]) => s);
}

type Outcome = { result: 'stored' | 'duplicate' } | { result: 'rejected'; reason: string };
const no = (reason: string): Outcome => ({ result: 'rejected', reason });
/**
 * One suggested person. `day` is the latest served day: its date and the orders it issued. A person already on the
 * project's list is a duplicate and the row is not changed.
 */
export async function suggest(tx: Tx, project: Project, day: { day: string; orders: readonly { id: string; lane?: string; max?: number }[] }, raw: unknown, now: Date): Promise<Outcome> {
  const parsed = SuggestionInput.safeParse(raw);
  if (!parsed.success) return no(inputDetail(parsed.error));
  const s = parsed.data;
  const who = person(s.person);
  if (who === '') return no(BAD_PERSON);
  const why = whyLine(s.why);
  if (why === '') return no('why: one line on why this person fits and how the founder knows them');
  const order = day.orders.find((o) => o.id === PEOPLE_ORDER);
  // A person who wrote in first is taken on any day with a Sell order; the others only when the people order was issued.
  if (s.source === INBOUND ? !order && !day.orders.some((o) => o.lane === 'sell') : !order) return no(s.source === INBOUND ? NO_INBOUND_ORDER : NO_PEOPLE_ORDER);
  if (sourcesOff(project.people_off, day.day).includes(s.source)) return no(SOURCE_OFF);
  if ((await skippedPeople(tx, project.builder_id)).has(who)) return no(MARKED_SKIP);
  if (await personRow(tx, project.id, who)) return { result: 'duplicate' };
  // A row v2.1 stored with a host-like prefix cut: a person it already reached is not suggested again under the full form.
  const legacy = legacyPerson(who) === who ? undefined : await personRow(tx, project.id, legacyPerson(who));
  if (legacy && legacy.sent_at !== null) return { result: 'duplicate' };
  const max = order?.max ?? SUGGEST_PER_DAY;
  const [c] = await tx<{ today: number; waiting: number }[]>`
    SELECT (count(*) FILTER (WHERE suggested_on = ${day.day}::date))::int AS today, (count(*) FILTER (WHERE ${WAITING(tx)}))::int AS waiting
    FROM brain_people p WHERE p.project_id = ${project.id}`;
  if (c.today >= max) return no(dayFull(max));
  if (c.waiting >= UNANSWERED_MAX) return no(LIST_FULL);
  await tx`
    INSERT INTO brain_people (builder_id, project_id, person, status, channel, source, known, why, suggested_on, created_at)
    VALUES (${project.builder_id}, ${project.id}, ${who}, 'suggested', ${s.channel}, ${s.source}, ${s.known}, ${why}, ${day.day}::date, ${now})`;
  return { result: 'stored' };
}

export type PeopleTap = { approved: number; skipped: number; dropped: number; duplicates: number; rejected: { person: string; reason: string }[] };
/**
 * The founder's answer on the people: the skips first, then the approvals, each person by name. A skip may name a person who was never suggested, and drops every
 * draft that waits for the person in any of the founder's projects. `call` names the report call that carries the tap.
 */
export async function tapPeople(tx: Tx, project: Project, approved: readonly string[], skipped: readonly string[], call: string, now: Date): Promise<PeopleTap> {
  const out: PeopleTap = { approved: 0, skipped: 0, dropped: 0, duplicates: 0, rejected: [] };
  const fresh = new Set<string>();
  for (const raw of new Set(skipped)) {
    const who = person(raw);
    if (who === '') { out.rejected.push({ person: raw, reason: BAD_PERSON }); continue; }
    if ((await personRow(tx, project.id, who))?.skipped_at) { out.duplicates++; continue; }
    await tx`
      INSERT INTO brain_people (builder_id, project_id, person, status, skipped_at, created_at) VALUES (${project.builder_id}, ${project.id}, ${who}, 'suggested', ${now}, ${now})
      ON CONFLICT (project_id, person) DO UPDATE SET skipped_at = COALESCE(brain_people.skipped_at, EXCLUDED.skipped_at)`;
    out.skipped++;
    fresh.add(who);
  }
  if (fresh.size > 0) {
    const waiting = await tx<{ id: string; who: string | null }[]>`
      SELECT e.id, e.payload->>'recipient' AS who FROM brain_events e JOIN brain_projects pr ON pr.id = e.project_id
      WHERE pr.builder_id = ${project.builder_id} AND e.type = 'send' AND e.state = 'intended'`;
    const ids = waiting.filter((r) => fresh.has(person(r.who))).map((r) => r.id);
    if (ids.length > 0) await tx`UPDATE brain_events SET state = 'failed', payload = payload || ${tx.json({ failed_at: now.toISOString(), person_skipped: true } as never)} WHERE id IN ${tx(ids)}`;
    out.dropped = ids.length;
  }
  const gone = await skippedPeople(tx, project.builder_id);
  for (const raw of new Set(approved)) {
    const who = person(raw);
    if (who === '') { out.rejected.push({ person: raw, reason: BAD_PERSON }); continue; }
    if (gone.has(who)) { out.rejected.push({ person: who, reason: MARKED_SKIP }); continue; }
    const row = await personRow(tx, project.id, who);
    if (!row || (row.status === 'suggested' && (row.shown_on === null || row.source === null))) { out.rejected.push({ person: who, reason: NOT_SUGGESTED }); continue; }
    if (row.status !== 'suggested') { out.duplicates++; continue; }
    await tx`UPDATE brain_people SET status = CASE WHEN drafted_at IS NULL THEN 'approved' ELSE 'drafted' END, approved_at = ${now}, approved_call = ${call} WHERE id = ${row.id} AND status = 'suggested'`;
    out.approved++;
  }
  return out;
}

/**
 * Why a draft is not stored for this person, or null. A first message needs a person the founder approved or one
 * still suggested (a row a skip alone made is neither), and no other first message; `suggestedHeld` is how many first
 * drafts already wait for suggested people. A follow-up needs a person who was sent a message. A reply needs a person
 * reported as replied in an earlier report than `call`, and no other reply waiting. Pure.
 */
export function draftProblem(kind: string, row: PersonRow | undefined, f: { firstHeld: boolean; replyHeld: boolean }, suggestedHeld: number, call: string): string | null {
  if (kind === 'first') {
    if (!row || row.source === null && row.status === 'suggested' || !['suggested', 'approved', 'drafted'].includes(row.status)) return row && row.sent_at !== null ? ONE_FIRST : NOT_LISTED;
    if (row.status !== 'suggested' && (row.approved_at === null || row.approved_call === null)) return NOT_LISTED;
    if (f.firstHeld) return ONE_FIRST;
    if (row.status === 'suggested' && suggestedHeld >= SUGGESTED_DRAFTS_MAX) return SUGGESTED_DRAFTS_FULL;
    return null;
  }
  if (kind === 'follow_up') return !row || row.sent_at === null ? NOT_SENT : null;
  if (!row || row.sent_at === null || row.replied_at === null || row.replied_call === call) return REPLY_NOT_SENT;
  return f.replyHeld ? ONE_REPLY : null;
}
/** A draft still in play: of the project's two latest days (today's batch and the one carried into it). */
const LIVE = (tx: Tx, projectId: string) => tx`
  e.project_id = ${projectId} AND e.type = 'send' AND e.state = 'intended' AND COALESCE(e.payload->>'kind', 'first') = 'first'
  AND e.payload->>'day' IN (SELECT d.day::text FROM brain_days d WHERE d.project_id = ${projectId} ORDER BY d.day DESC LIMIT 2)`;
/** First drafts that wait for people of the project who are still suggested. Reads only. */
export async function suggestedHeld(tx: Tx, projectId: string): Promise<number> {
  const [c] = await tx<{ n: number }[]>`
    SELECT count(*)::int AS n FROM brain_events e JOIN brain_people p ON p.project_id = e.project_id AND p.person = e.payload->>'recipient'
    WHERE ${LIVE(tx, projectId)} AND p.status = 'suggested'`;
  return c.n;
}
/** Why the batch tap does not record a first message to this person as sent, or null: the approval is from an earlier report. Pure. */
export function sentProblem(row: PersonRow | undefined, call: string): string | null {
  // The recorded approval alone counts: a status (paid, say) is never one.
  if (!row || row.approved_at === null || row.approved_call === null || row.status === 'suggested') return NOT_APPROVED;
  return row.approved_call === call ? APPROVED_NOW : null;
}
/** A first draft was stored for the person. The status moves only for an approved person. */
export const markDrafted = (tx: Tx, projectId: string, who: string, now: Date) =>
  tx`UPDATE brain_people SET status = CASE WHEN status = 'approved' THEN 'drafted' ELSE status END, drafted_at = ${now} WHERE project_id = ${projectId} AND person = ${who} AND status IN ('suggested', 'approved', 'drafted')`;
/** The batch tap recorded a send to the person. Only a person on the list has a row to mark. */
export const markSent = (tx: Tx, project: Pick<Project, 'id'>, who: string, now: Date) => tx`
  UPDATE brain_people SET sent_at = COALESCE(sent_at, ${now}), status = CASE WHEN status IN ('suggested', 'approved', 'drafted') THEN 'sent' ELSE status END
  WHERE project_id = ${project.id} AND person = ${who}`;

/**
 * A payment that stopped counting (reversed, or no longer verified) lets go of its person: the row returns to the
 * status its recorded facts give, and can take a later payment.
 */
export const unpayReversed = (tx: Tx, projectId: string) => tx`
  UPDATE brain_people p SET money_id = NULL, paid_at = NULL,
    status = CASE WHEN p.call_at IS NOT NULL THEN 'call' WHEN p.replied_at IS NOT NULL THEN 'replied' WHEN p.sent_at IS NOT NULL THEN 'sent'
                  WHEN p.approved_at IS NOT NULL AND p.drafted_at IS NOT NULL THEN 'drafted' WHEN p.approved_at IS NOT NULL THEN 'approved' ELSE 'suggested' END
  FROM brain_money m WHERE m.id = p.money_id AND p.project_id = ${projectId} AND (m.status <> 'verified' OR m.reversed IS NOT NULL)`;
/**
 * `person_status`: replied and call (Growth's claims, for a person who was sent a message) and paid (a verified live
 * payment row of this project, not reversed, matched to no one else). Nothing is taken for a skipped person.
 * `payload` is the prepared one; `call` names the report, so a reply is drafted only in a later one.
 */
export async function setStatus(tx: Tx, project: Project, payload: { person: string; status: (typeof REPORTED_STATUSES)[number]; stripe_id?: string }, now: Date, call: string): Promise<{ ok: true; money_id?: string } | { ok: false; reason: string }> {
  const who = payload.person;
  if ((await skippedPeople(tx, project.builder_id)).has(who)) return { ok: false, reason: MARKED_SKIP };
  if (payload.status === 'paid') await unpayReversed(tx, project.id);
  const row = await personRow(tx, project.id, who);
  if (payload.status !== 'paid') {
    if (!row || row.sent_at === null) return { ok: false, reason: NOT_REACHED };
    const status = STATUSES.indexOf(row.status) < STATUSES.indexOf(payload.status) ? payload.status : row.status;
    if (payload.status === 'replied') await tx`UPDATE brain_people SET status = ${status}, replied_at = COALESCE(replied_at, ${now}), replied_call = COALESCE(replied_call, ${call}) WHERE id = ${row.id}`;
    else await tx`UPDATE brain_people SET status = ${status}, call_at = COALESCE(call_at, ${now}) WHERE id = ${row.id}`;
    return { ok: true };
  }
  const [money] = payload.stripe_id === undefined ? [] : await tx<{ id: string }[]>`
    SELECT id FROM brain_money WHERE project_id = ${project.id} AND stripe_object_id = ${payload.stripe_id} AND kind = 'payment' AND status = 'verified' AND reversed IS NULL`;
  if (!money) return { ok: false, reason: NO_VERIFIED_PAYMENT };
  const [taken] = await tx<{ person: string; project_id: string }[]>`SELECT person, project_id FROM brain_people WHERE money_id = ${money.id}`;
  if (taken) return taken.person === who && String(taken.project_id) === String(project.id) ? { ok: true, money_id: String(money.id) } : { ok: false, reason: PAYMENT_TAKEN };
  if (row && row.money_id !== null) return { ok: false, reason: ALREADY_PAID };
  await tx`
    INSERT INTO brain_people (builder_id, project_id, person, status, paid_at, money_id, created_at) VALUES (${project.builder_id}, ${project.id}, ${who}, 'paid', ${now}, ${money.id}, ${now})
    ON CONFLICT (project_id, person) DO UPDATE SET status = 'paid', paid_at = EXCLUDED.paid_at, money_id = EXCLUDED.money_id`;
  return { ok: true, money_id: String(money.id) };
}

/**
 * A source Growth could not read: kept on the project until the operator clears it or SOURCE_OFF_DAYS pass. A mark
 * that still counts is left as it is; a cleared one starts again. Returns the column as stored.
 */
export async function sourceOff(tx: Tx, project: Project, source: string, now: Date): Promise<Record<string, string>> {
  const off = project.people_off ?? {};
  if (sourcesOff(off, now.toISOString().slice(0, 10)).includes(source)) return off;
  const [row] = await tx<{ people_off: Record<string, string> }[]>`
    UPDATE brain_projects SET people_off = people_off || jsonb_build_object(${source}::text, '') WHERE id = ${project.id} RETURNING people_off`;
  return row.people_off;
}

/**
 * What the people orders read: how many suggestions today's order asks for, the sources still open, how many
 * suggested people wait, the room for first drafts (the batch and what is left of the 24 hour limit), and the approved
 * people with no live or sent first message, warm first, then in channel order, cut to the room. It first lets go
 * of payments that stopped counting (`unpayReversed`).
 */
export async function peopleFacts(tx: Tx, project: Project, now: Date, carriedFirst: number): Promise<PeopleFacts> {
  await unpayReversed(tx, project.id);
  const off = sourcesOff(project.people_off, now.toISOString().slice(0, 10));
  const [c] = await tx<{ waiting: number }[]>`SELECT count(*)::int AS waiting FROM brain_people p WHERE p.project_id = ${project.id} AND ${WAITING(tx)}`;
  const rows = await tx<{ person: string; channel: string | null; status: string }[]>`
    SELECT person, channel, status FROM brain_people
    WHERE project_id = ${project.id} AND status IN ('approved', 'drafted') AND skipped_at IS NULL
    ORDER BY (known = 'warm') DESC NULLS LAST, array_position(${[...DRAFT_CHANNELS]}::text[], channel), id LIMIT 300`;
  const draftFor: Record<string, string[]> = {};
  let listed = 0;
  const batch = rows.length + c.waiting === 0 ? 0 : Math.max(0, Math.min(FIRST_MAX - carriedFirst, FIRST_SENDS_PER_DAY - (await doneIn24h(tx, project.builder_id, now)).first));
  if (rows.length > 0) {
    const gone = await skippedPeople(tx, project.builder_id);
    const live = new Set((await tx<{ who: string | null }[]>`
      SELECT e.payload->>'recipient' AS who FROM brain_events e WHERE ${LIVE(tx, project.id)}`).map((r) => person(r.who)));
    const picked = rows.filter((r) => !gone.has(r.person) && !live.has(r.person)).slice(0, batch);
    listed = picked.length;
    for (const ch of DRAFT_CHANNELS) {
      const names = picked.filter((r) => (r.channel ?? DRAFT_CHANNELS[0]) === ch).map((r) => r.person);
      if (names.length > 0) draftFor[ch] = names;
    }
  }
  return {
    wanted: Math.max(0, Math.min(SUGGEST_PER_DAY, UNANSWERED_MAX - c.waiting)),
    sources: PEOPLE_SOURCES.filter((s) => !off.includes(s)),
    draftFor,
    waiting: c.waiting,
    // Never more than will be taken: the approved people listed, and the suggested people who can still get a draft.
    room: Math.min(batch, listed + (c.waiting === 0 || batch === 0 ? 0 : Math.max(0, Math.min(c.waiting, SUGGESTED_DRAFTS_MAX) - (await suggestedHeld(tx, project.id))))),
  };
}

type Shown = { person: string; via: string; why: string };
/**
 * The people block of the day's brief. `suggested` is Growth's claims, for the founder's answer: people who wrote in
 * first, then warm before cold, then by source. A person whose first draft waits is shown before one with none. `approved`, `sent` and `paid` are counted from what the brain recorded or checked; `reported`
 * holds Growth's claims. `cannot_read` names a source once.
 */
export type BriefPeople = {
  suggested?: { inbound?: Shown[]; warm?: Shown[]; cold?: Shown[] };
  more?: number;
  approved?: number;
  sent?: number;
  paid?: number;
  reported?: { replied?: number; call?: number };
  cannot_read?: string[];
};
const positive = <T extends Record<string, unknown>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== 0 && !(Array.isArray(v) && v.length === 0))) as T;

/** Whether any suggested person waits for the founder's yes. Reads only. */
export async function peopleWaiting(tx: Tx, projectId: string): Promise<boolean> {
  return (await tx`SELECT 1 FROM brain_people p WHERE p.project_id = ${projectId} AND ${WAITING(tx)} LIMIT 1`).length > 0;
}

/**
 * The people block for `today`'s reply, or undefined when there is nothing in it. It stamps what it shows. `chars` is
 * the room the suggested people may take: day.ts gives what the day's budget has left, so the reply stays inside it.
 * One person is always shown.
 */
export async function peopleBrief(tx: Tx, project: Project, today: string, chars: number = BRIEF_PEOPLE_CHARS): Promise<BriefPeople | undefined> {
  const room = Math.min(chars, BRIEF_PEOPLE_CHARS);
  const open = await tx<{ id: string; person: string; known: string; source: string; why: string | null; shown_on: string | null }[]>`
    SELECT p.id, p.person, p.known, p.source, p.why, p.shown_on::text AS shown_on FROM brain_people p WHERE p.project_id = ${project.id} AND ${WAITING(tx)}
    ORDER BY (p.drafted_at IS NOT NULL) DESC, (p.source = ${INBOUND}) DESC, (p.known = 'warm') DESC NULLS LAST, array_position(${[...PEOPLE_SOURCES]}::text[], p.source), p.id LIMIT ${BRIEF_PEOPLE_MAX * 4}`;
  const gone = open.length > 0 ? await skippedPeople(tx, project.builder_id) : new Set<string>();
  const shown: (typeof open)[number][] = [];
  let used = 0;
  for (const r of open.filter((x) => !gone.has(x.person))) {
    const size = JSON.stringify({ person: r.person, via: r.source, why: r.why ?? '' }).length + 1;
    if (shown.length >= BRIEF_PEOPLE_MAX || (shown.length > 0 && used + size > room)) break;
    shown.push(r);
    used += size;
  }
  const fresh = shown.filter((r) => r.shown_on === null).map((r) => r.id);
  if (fresh.length > 0) await tx`UPDATE brain_people SET shown_on = ${today}::date WHERE id IN ${tx(fresh)}`;
  const [c] = await tx<{ waiting: number; approved: number; sent: number; replied: number; call: number; paid: number }[]>`
    SELECT (count(*) FILTER (WHERE ${WAITING(tx)}))::int AS waiting,
           (count(*) FILTER (WHERE p.status IN ('approved', 'drafted') AND p.skipped_at IS NULL))::int AS approved,
           (count(*) FILTER (WHERE p.sent_at IS NOT NULL))::int AS sent,
           (count(*) FILTER (WHERE p.replied_at IS NOT NULL))::int AS replied,
           (count(*) FILTER (WHERE p.call_at IS NOT NULL))::int AS call,
           (count(*) FILTER (WHERE m.status = 'verified' AND m.reversed IS NULL))::int AS paid
    FROM brain_people p LEFT JOIN brain_money m ON m.id = p.money_id WHERE p.project_id = ${project.id}`;
  const off = project.people_off ?? {};
  const named = Object.keys(off).filter((s) => off[s] === '' || off[s] === today);
  if (named.some((s) => off[s] === '')) {
    await tx`UPDATE brain_projects SET people_off = ${tx.json(Object.fromEntries(Object.entries(off).map(([k, v]) => [k, v === '' ? today : v])) as never)} WHERE id = ${project.id}`;
  }
  const side = (group: string): Shown[] => shown.filter((r) => (r.source === INBOUND ? INBOUND : r.known) === group).map((r) => ({ person: r.person, via: r.source, why: r.why ?? '' }));
  const out = positive({
    suggested: shown.length > 0 ? positive({ inbound: side(INBOUND), warm: side('warm'), cold: side('cold') }) : undefined,
    more: Math.max(0, c.waiting - shown.length),
    approved: c.approved,
    sent: c.sent,
    paid: c.paid,
    reported: c.replied + c.call > 0 ? positive({ replied: c.replied, call: c.call }) : undefined,
    cannot_read: named,
  }) as BriefPeople;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * The people block of the record read: counts the brain recorded or checked, Growth's claims under `reported`, and
 * the people from paid down to approved, newest first, at most RECORD_PEOPLE_MAX. A paid person shows the amount of
 * the checked payment. Reads only.
 */
export type RecordPeople = {
  counts: { suggested: number; approved: number; drafted: number; sent: number; paid: number; skipped: number };
  reported: { replied: number; call: number };
  /** Sources marked as not readable that still count. */
  cannot_read?: string[];
  list?: { paid?: { person: string; amount: string }[]; call?: string[]; replied?: string[]; sent?: string[]; drafted?: string[]; approved?: string[] };
  more?: number;
};
export async function peopleRecord(tx: Tx, project: Project, today: string): Promise<RecordPeople | undefined> {
  const off = sourcesOff(project.people_off, today);
  const [c] = await tx<{ total: number; suggested: number; approved: number; drafted: number; sent: number; replied: number; call: number; paid: number; skipped: number; active: number }[]>`
    SELECT count(*)::int AS total,
           (count(*) FILTER (WHERE ${WAITING(tx)}))::int AS suggested,
           (count(*) FILTER (WHERE p.status = 'approved' AND p.skipped_at IS NULL))::int AS approved,
           (count(*) FILTER (WHERE p.status = 'drafted' AND p.skipped_at IS NULL))::int AS drafted,
           (count(*) FILTER (WHERE p.sent_at IS NOT NULL))::int AS sent,
           (count(*) FILTER (WHERE p.replied_at IS NOT NULL))::int AS replied,
           (count(*) FILTER (WHERE p.call_at IS NOT NULL))::int AS call,
           (count(*) FILTER (WHERE m.status = 'verified' AND m.reversed IS NULL))::int AS paid,
           (count(*) FILTER (WHERE p.skipped_at IS NOT NULL))::int AS skipped,
           (count(*) FILTER (WHERE p.status <> 'suggested' AND p.skipped_at IS NULL))::int AS active
    FROM brain_people p LEFT JOIN brain_money m ON m.id = p.money_id WHERE p.project_id = ${project.id}`;
  if (c.total === 0 && off.length === 0) return undefined;
  const rows = await tx<{ person: string; status: Status; sent: boolean; replied: boolean; call: boolean; amount: string | null; currency: string | null }[]>`
    SELECT p.person, p.status, p.sent_at IS NOT NULL AS sent, p.replied_at IS NOT NULL AS replied, p.call_at IS NOT NULL AS call,
           CASE WHEN m.status = 'verified' AND m.reversed IS NULL THEN m.amount::text END AS amount, m.currency
    FROM brain_people p LEFT JOIN brain_money m ON m.id = p.money_id
    WHERE p.project_id = ${project.id} AND p.status <> 'suggested' AND p.skipped_at IS NULL
    ORDER BY array_position(${[...STATUSES]}::text[], p.status) DESC, p.id DESC LIMIT ${RECORD_PEOPLE_MAX}`;
  const list: NonNullable<RecordPeople['list']> = {};
  let named = 0;
  let used = 0;
  for (const r of rows) {
    used += r.person.length + 3;
    if (named > 0 && used > RECORD_PEOPLE_CHARS) break;
    named++;
    if (r.status === 'paid' && r.amount !== null && r.currency !== null) (list.paid ??= []).push({ person: r.person, amount: moneyText(Number(r.amount), r.currency) });
    else {
      // A payment that no longer counts leaves the person where the recorded facts put them.
      const at = r.status !== 'paid' ? r.status : r.call ? 'call' : r.replied ? 'replied' : r.sent ? 'sent' : null;
      if (at !== null && at !== 'suggested') (list[at as 'call' | 'replied' | 'sent' | 'drafted' | 'approved'] ??= []).push(r.person);
    }
  }
  return {
    counts: { suggested: c.suggested, approved: c.approved, drafted: c.drafted, sent: c.sent, paid: c.paid, skipped: c.skipped },
    reported: { replied: c.replied, call: c.call },
    ...(off.length > 0 ? { cannot_read: off } : {}),
    ...(named > 0 ? { list } : {}),
    ...(c.active > named ? { more: c.active - named } : {}),
  };
}
