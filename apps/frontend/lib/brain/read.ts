/**
 * Brain v2.0: the record read. `day` with `read: "record"` returns EarnKit's side of the company and nothing else:
 * the stage and the gates the founder passed, the offer and customer lines, the settings, the money totals and the
 * last 10 money rows, the sends by status, the people list (counts, and the people from paid down to approved, at
 * most 60), the streak and the last 7 served days with their usage. Chief answers the
 * founder from it, and a fresh bot starts from it. It writes nothing. A money row shows the last 4 characters of its
 * Stripe id and never the id; no key name and no payment tag is in the reply.
 */
import type postgres from 'postgres';
import { DEFAULT_BRIEF_TIME, dayOf, isBriefTime, routineTime } from './calendar';
import { PREPARED_KINDS, SEND_KINDS } from './guards';
import { MATERIALS } from './materials';
import { termsUrl, missingTermsFields } from './offer';
import { moneyText } from './orders';
import { peopleRecord, type RecordPeople } from './people';
import type { Project, Stage } from './projects';
import { recId, type Rec } from './record';

type Tx = postgres.TransactionSql;
export const RECORD_MONEY_ROWS = 10;
export const RECORD_DAYS = 7;
export const RECORD_GATES = 20;
/** Programs named in the record read, newest first, at most. */
export const RECORD_APPLICATIONS = 5;

export type RecordReply = {
  project: { slug: string; stage: Stage; since: string };
  /** Brain v2.3: the confirmed record with its date, and a proposal that waits for the founder's yes (a bot's claim). */
  record?: Rec & { on: string };
  record_proposed?: Rec & { id: string };
  /** Each gate the founder said yes to, and the date of the latest yes. The batch and the people answer are not listed. */
  gates?: Record<string, string>;
  offer?: { product?: string; promise?: string; price?: string; delivery_days?: number; pay?: string; terms?: string; legal_review: boolean };
  /** `routine_at`: when Chief's routine runs. `founder_reads_brief_at`: when the founder reads the brief it prepares. Both on the clock of `time_zone`. */
  settings: { time_zone: string; routine_at: string; founder_reads_brief_at: string; usage_share_pct: number; usage_reset_dow: number };
  money: { verified?: string; payments: number; test: number; reversed: number; rows?: { on: string; status: string; amount: string; id?: string }[] };
  sends: { drafted: number; sent: number; not_sent: number; first_on?: string };
  /** Brain v2.1: the founder's people list. `counts` are recorded or checked; `reported` are Growth's claims. */
  people?: RecordPeople;
  /** Brain v2.2: posts the founder's tap recorded as posted or skipped, comments posted, and the post streak. */
  posts?: { posted: number; skipped: number; comments?: number; streak?: number };
  /** Brain v2.2: grant applications the founder's tap recorded as submitted or skipped, those waiting, and the programs submitted to (catalog ids). Results stay with the grant tools. */
  applications?: { submitted?: number; skipped?: number; waiting?: number; programs?: string[] };
  /** Brain v2.2: the links bots reported, by kind, with the date. Claims: EarnKit never opened one. */
  materials?: Record<string, { link: string; on: string }>;
  streak?: number;
  /** The last served days, newest first. `usage`: the figure at the day call and at the last report. */
  days?: { day: string; orders: number; done: number; drafts: number; batch?: 'sent' | 'skipped' | 'unsent'; usage?: (number | null)[] }[];
};

const lean = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0) && !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0))) as T;

/** The record of one project. Reads only. `streak` is given by the caller (day.ts owns it). */
export async function readRecord(tx: Tx, project: Project, zone: string, streak: number | undefined, now: Date = new Date(), postStreakOf: (tx: Tx, projectId: string, today: string) => Promise<number | undefined> = async () => undefined): Promise<RecordReply> {
  const on = (d: Date): string => dayOf(d, zone);
  const gates = await tx<{ gate: string; at: Date }[]>`
    SELECT payload->>'gate' AS gate, max(created_at) AS at FROM brain_events
    WHERE project_id = ${project.id} AND type = 'founder_yes' AND source = 'trusted' AND payload->>'gate' NOT IN ('batch', 'people')
    GROUP BY 1 ORDER BY 2 DESC LIMIT ${RECORD_GATES}`;
  const legal = await tx`SELECT 1 FROM brain_events WHERE project_id = ${project.id} AND type = 'legal_review_logged' AND source = 'trusted' LIMIT 1`;
  const totals = await tx<{ status: string; currency: string; reversed: boolean; amount: string; c: number }[]>`
    SELECT status, currency, reversed IS NOT NULL AS reversed, sum(amount)::text AS amount, count(*)::int AS c FROM brain_money
    WHERE project_id = ${project.id} AND kind = 'payment' GROUP BY 1, 2, 3 ORDER BY 2`;
  const live = totals.filter((t) => t.status === 'verified' && !t.reversed);
  const n = (pick: (t: (typeof totals)[number]) => boolean): number => totals.filter(pick).reduce((sum, t) => sum + t.c, 0);
  const rows = await tx<{ status: string; amount: string; currency: string; reversed: string | null; created_at: Date; last4: string | null }[]>`
    SELECT status, amount, currency, reversed, created_at, right(stripe_object_id, 4) AS last4 FROM brain_money
    WHERE project_id = ${project.id} ORDER BY created_at DESC, id DESC LIMIT ${RECORD_MONEY_ROWS}`;
  const [sends] = await tx<{ drafted: number; sent: number; not_sent: number }[]>`
    SELECT (count(*) FILTER (WHERE state = 'intended'))::int AS drafted, (count(*) FILTER (WHERE state = 'done'))::int AS sent, (count(*) FILTER (WHERE state = 'failed'))::int AS not_sent
    FROM brain_events WHERE project_id = ${project.id} AND type = 'send' AND COALESCE(payload->>'kind', 'first') IN ${tx([...SEND_KINDS])}`;
  // Brain v2.2: what else was prepared for the founder's tap, by kind. Done is his tap; skipped is his too.
  const prepared = await tx<{ kind: string; done: number; skipped: number; waiting: number }[]>`
    SELECT payload->>'kind' AS kind, (count(*) FILTER (WHERE state = 'done'))::int AS done, (count(*) FILTER (WHERE state = 'failed' AND payload->'skipped' = 'true'::jsonb))::int AS skipped,
           (count(*) FILTER (WHERE state = 'intended'))::int AS waiting
    FROM brain_events WHERE project_id = ${project.id} AND type = 'send' AND payload->>'kind' IN ${tx([...PREPARED_KINDS])} GROUP BY 1`;
  const of = (kind: string) => prepared.find((r) => r.kind === kind);
  const postStreak = await postStreakOf(tx, project.id, dayOf(now, zone));
  const submitted = await tx<{ program: string }[]>`
    SELECT payload->>'program' AS program FROM brain_events WHERE project_id = ${project.id} AND type = 'send' AND state = 'done' AND payload->>'kind' = 'application' ORDER BY id DESC LIMIT ${RECORD_APPLICATIONS}`;
  const positive = <T extends Record<string, unknown>>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== 0 && !(Array.isArray(v) && v.length === 0))) as T;
  const days = await tx<{ day: string; orders: number; done: number; drafts: number; sent: boolean; tapped: boolean; usage_start: string | null; usage_end: string | null }[]>`
    SELECT d.day::text AS day, jsonb_array_length(d.orders) AS orders, d.drafts, d.batch_sent_at IS NOT NULL AS sent, d.batch_tapped_at IS NOT NULL AS tapped, d.usage_start, d.usage_end,
      (SELECT count(*)::int FROM brain_runs r WHERE r.project_id = d.project_id AND r.day = d.day AND r.status = 'done' AND COALESCE(r.outcome, 'done') <> 'blocked') AS done
    FROM brain_days d WHERE d.project_id = ${project.id} ORDER BY d.day DESC LIMIT ${RECORD_DAYS}`;
  const offerSet = project.price_cents !== null && project.currency !== null;
  const num = (v: string | null): number | null => (v === null ? null : Number(v));
  return lean({
    project: lean({ slug: project.slug, stage: project.stage, since: on(project.stage_entered_at) }),
    record: project.record?.confirmed ? { ...project.record.confirmed.rec, on: project.record.confirmed.on } : undefined,
    record_proposed: project.record?.proposed ? { id: project.record.proposed.id ?? recId(project.record.proposed.rec), ...project.record.proposed.rec } : undefined,
    gates: Object.fromEntries(gates.map((g) => [g.gate, on(g.at)])),
    offer: project.product_name === null && !offerSet ? undefined : lean({
      product: project.product_name ?? undefined,
      promise: project.promise ?? undefined,
      price: offerSet ? `${moneyText(project.price_cents!, project.currency!)}, once` : undefined,
      delivery_days: project.delivery_days,
      pay: project.payment_link_url ?? undefined,
      terms: missingTermsFields(project).length === 0 ? termsUrl(project.slug) : undefined,
      legal_review: legal.length > 0,
    }),
    settings: { time_zone: project.time_zone, routine_at: routineTime(isBriefTime(project.brief_time) ? project.brief_time : DEFAULT_BRIEF_TIME), founder_reads_brief_at: project.brief_time, usage_share_pct: project.usage_share_pct, usage_reset_dow: project.usage_reset_dow },
    money: lean({
      verified: live.map((t) => moneyText(Number(t.amount), t.currency)).join(', ') || undefined,
      payments: n((t) => t.status === 'verified' && !t.reversed),
      test: n((t) => t.status === 'verified_test'),
      reversed: n((t) => t.reversed),
      rows: rows.map((r) => lean({ on: on(r.created_at), status: r.reversed ?? r.status, amount: moneyText(Number(r.amount), r.currency), id: r.last4 ?? undefined })),
    }),
    sends: lean({ ...sends, first_on: project.first_send_at === null ? undefined : on(project.first_send_at) }),
    people: await peopleRecord(tx, project, on(now)),
    posts: of('post') || of('comment') ? lean({ posted: of('post')?.done ?? 0, skipped: of('post')?.skipped ?? 0, comments: of('comment')?.done || undefined, streak: postStreak }) : undefined,
    applications: of('application') ? positive({ submitted: of('application')!.done, skipped: of('application')!.skipped, waiting: of('application')!.waiting, programs: submitted.map((r) => r.program) }) : undefined,
    materials: Object.fromEntries(MATERIALS.filter((k) => project.materials?.[k]).map((k) => [k, { link: project.materials[k]!.url, on: project.materials[k]!.on }])),
    streak,
    days: days.map((d) => lean({
      day: d.day, orders: d.orders, done: d.done, drafts: d.drafts,
      batch: d.drafts > 0 ? (d.sent ? ('sent' as const) : d.tapped ? ('skipped' as const) : ('unsent' as const)) : undefined,
      usage: d.usage_start === null && d.usage_end === null ? undefined : [num(d.usage_start), num(d.usage_end)],
    })),
  });
}
