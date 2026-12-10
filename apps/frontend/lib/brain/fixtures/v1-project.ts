/**
 * Brain v2.0 task 16: projects as Brain v1.1 left them, written the way v1.1 wrote its rows, and the carry-over as
 * SQL. v1 runs have no `day`; v1 sends have no `day` in their payload; an open run is `due`, `running` or `overdue`.
 * Used by carry.test.ts only. The two statements are the ones db/schema.sql runs at every migrate.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';
import { sql } from '../../v5/db';
import { newPaymentTag } from '../projects';
import { SAMPLE_OFFER, type Seeded } from '../samples';

/**
 * Brain v2.1: the statement in db/schema.sql that copies the old skip marks and sent first messages into the people
 * list, read from the file so the test runs what the migrate runs.
 */
export const PEOPLE_COPY = ((schema: string) => schema.slice(schema.indexOf('INSERT INTO brain_people (builder_id, project_id, person, status, channel, sent_at, skipped_at, created_at)\nSELECT')))(
  readFileSync(join(import.meta.dirname, '..', '..', '..', 'db', 'schema.sql'), 'utf8'),
);
/** The carry-over. Each is safe to run twice: the second run matches no row. */
export const CARRY_STATEMENTS = [
  "UPDATE brain_projects SET stage = 'intake' WHERE stage = 'discover'",
  "UPDATE brain_runs SET status = 'failed', outcome = 'superseded' WHERE status IN ('due', 'running', 'overdue') AND day IS NULL",
] as const;
/**
 * The dry run: reads only, and prints what the two statements would change. Run it before the migrate (it needs no
 * v2 column: before the migrate every run is a v1 run) and after it (both counts are then 0).
 */
export const CARRY_DRY_RUN = `
SELECT 'projects in discover, to move to intake' AS what, count(*)::int AS rows, COALESCE(string_agg(slug, ', ' ORDER BY id), '') AS which
  FROM brain_projects WHERE stage = 'discover'
UNION ALL
SELECT 'open v1 runs, to close as superseded', count(*)::int, COALESCE(string_agg(p.slug || ' ' || r.role || ' ' || COALESCE(r.step_id, '') || ' ' || r.status, ', ' ORDER BY r.id), '')
  FROM brain_runs r JOIN brain_projects p ON p.id = r.project_id
  WHERE r.status IN ('due', 'running', 'overdue') AND (to_jsonb(r)->>'day') IS NULL`;

const DAY_MS = 86_400_000;
export const V1_STAGES = ['discover', 'intake', 'validate', 'build', 'sell', 'deliver', 'killed'] as const;
export type V1Stage = (typeof V1_STAGES)[number];

/** One founder with one project at `stage`, as v1.1 would have it on `now`. */
export async function seedV1(stage: V1Stage, now: Date): Promise<Seeded> {
  const db = sql();
  const ago = (days: number): Date => new Date(now.getTime() - days * DAY_MS);
  const n = randomInt(1, 2_000_000_000);
  const [b] = await db`INSERT INTO builders (github_id, login) VALUES (${n}, ${'brain-v1-' + n}) RETURNING id`;
  const early = stage === 'discover' || stage === 'intake';
  const { first_offer: _customer, ...offer } = SAMPLE_OFFER;
  void _customer;
  const row = {
    builder_id: b.id, slug: `v1-${stage}-${n}`, payment_tag: newPaymentTag(), stage, stage_entered_at: ago(6),
    idea_raw: stage === 'discover' ? null : 'A bot team for solo founders',
    ...(early ? {} : { ...offer, offer_set_at: ago(20), first_send_at: ago(9), review_at: ago(-21) }),
  };
  const [p] = await db`INSERT INTO brain_projects ${db(row as never)} RETURNING id, slug, payment_tag`;
  const seeded: Seeded = { builderId: b.id as number, id: p.id as string, slug: p.slug as string, tag: p.payment_tag as string };
  const run = (role: string, step: string, status: string, at: Date, more: { outcome?: string | null; steps?: string[] } = {}) =>
    db`INSERT INTO brain_runs (project_id, role, step_id, step_ids, outcome, status, next_due, started_at, finished_at, playbook_version, cost, created_at)
       VALUES (${p.id}, ${role}, ${step}, ${more.steps ?? null}, ${more.outcome === undefined ? (status === 'done' ? 'done' : null) : more.outcome}, ${status}, ${new Date(at.getTime() + DAY_MS)}, ${at},
               ${status === 'done' ? at : null}, 'v1.1', ${db.json({ tokens: 9000, source: 'bot' })}, ${at})`;
  const event = (type: string, payload: Record<string, unknown>, at: Date, more: { key?: string; state?: string; channel?: string } = {}) =>
    db`INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at)
       VALUES (${p.id}, ${type}, ${more.key ?? null}, ${more.state ?? 'done'}, 'trusted', ${more.channel ?? null}, ${db.json(payload as never)}, ${at})`;
  if (stage === 'discover') {
    await run('researcher', 'discover-researcher-scan', 'due', ago(1));
    return seeded;
  }
  // Intake: the idea class, two of the three checks done, one open run.
  await event('intake_classified', { kind: 'software' }, ago(25));
  const checksAt = stage === 'intake' ? ago(2) : ago(24);
  await run('researcher', 'intake-researcher-demand', 'done', checksAt);
  await run('cto', 'intake-cto-delivery-paragraph', 'done', checksAt);
  if (stage !== 'intake') await run('growth', 'intake-growth-count', 'done', checksAt);
  // One open run of each kind v1 left behind, and a routine run.
  await run('chief', 'routine', 'running', ago(1), { steps: ['sell-chief-brief', 'sell-chief-replies'] });
  await run('growth', 'routine', 'overdue', ago(3));
  if (early) return seeded;
  await event('founder_yes', { gate: 'first_offer', quote: 'yes, that offer' }, ago(21));
  await event('offer_set', offer, ago(20));
  await event('stage_change', { to: 'validate' }, ago(20));
  await event('legal_review_logged', { note: 'reviewed' }, ago(12));
  await event('template_approved', { name: 'first-dm', version: 1 }, ago(11));
  await db`INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof, created_at)
           VALUES (${p.id}, ${'ch_V1TEST_' + n}, 'payment', 4900, 'usd', false, 'verified_test', false, ${ago(13)})`;
  // v1 sends: a mark, then intended and done under one key, with no day on them. One draft was never sent.
  for (const [i, who] of ['ana', 'ben', 'cal'].entries()) {
    await event('list_mark', { recipient: who, mark: 'go' }, ago(10));
    await event('send', { recipient: who, kind: 'first', template: 'first-dm', done_at: ago(9 - i).toISOString() }, ago(9 - i), { key: `v1-send-${n}-${who}`, state: 'done', channel: 'x_dm' });
  }
  await event('send', { recipient: 'dee', kind: 'first', template: 'first-dm' }, ago(2), { key: `v1-send-${n}-dee`, state: 'intended', channel: 'x_dm' });
  await event('checkin', { role: 'chief' }, ago(1));
  return seeded;
}
