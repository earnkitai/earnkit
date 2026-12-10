/**
 * Brain v1 A1: the four brain tables in db/schema.sql (brain_projects, brain_runs, brain_events, brain_money). This
 * file's test database comes from the template, which has already run schema.sql twice; the tests prove the tables
 * are there, the two UNIQUE rules and every enum CHECK hold, and a further run of the file raises nothing.
 */
import { person } from './guards';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from '../v5/db';
import { newPaymentTag } from './projects';
import { checkSchema, describeViolations } from '../v6/schema-guard';

const SCHEMA = readFileSync(join(import.meta.dirname, '..', '..', 'db', 'schema.sql'), 'utf8');
const TABLES = ['brain_projects', 'brain_runs', 'brain_events', 'brain_money', 'brain_days', 'brain_people'];
const skip = !process.env.DATABASE_URL;
after(() => sql().end());

let n = 0;
/** A founder and one project of theirs, with every default. */
async function project(over: { slug?: string } = {}): Promise<{ builderId: number; id: string; slug: string }> {
  n++;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${880000 + n}, ${'brain-schema-' + n}) RETURNING id`;
  const slug = over.slug ?? `brain-schema-${n}`;
  const [p] = await sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage) VALUES (${b.id}, ${slug}, ${newPaymentTag()}, 'intake') RETURNING id`;
  return { builderId: b.id as number, id: p.id as string, slug };
}
/** The Postgres error of a statement that must fail: its code and the constraint it names. */
async function refused(run: () => Promise<unknown>): Promise<{ code?: string; constraint?: string }> {
  try {
    await run();
  } catch (e) {
    const x = e as { code?: string; constraint_name?: string };
    return { code: x.code, constraint: x.constraint_name };
  }
  return {};
}
const UNIQUE = '23505';
const CHECK = '23514';

test('the brain tables exist after the template is built', { skip }, async () => {
  const rows = await sql()<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name LIKE 'brain\\_%'`;
  assert.deepEqual(rows.map((r) => r.table_name).sort(), [...TABLES].sort());
});

test('schema.sql passes the additive-only guard with the brain tables in it', () => {
  assert.deepEqual(checkSchema(SCHEMA), [], describeViolations(checkSchema(SCHEMA)));
  for (const t of TABLES) assert.match(SCHEMA, new RegExp(`CREATE TABLE IF NOT EXISTS ${t} \\(`));
});

test('applying schema.sql again raises no error and keeps the brain rows', { skip }, async () => {
  const p = await project();
  await sql().unsafe(SCHEMA);
  await sql().unsafe(SCHEMA);
  const [row] = await sql()`SELECT slug FROM brain_projects WHERE id = ${p.id}`;
  assert.equal(row.slug, p.slug);
});

test('a new project gets the defaults: 7 delivery days, no extensions, not sensitive, the two Stripe key names', { skip }, async () => {
  const p = await project();
  const [row] = await sql()`SELECT * FROM brain_projects WHERE id = ${p.id}`;
  assert.equal(row.delivery_days, 7);
  assert.equal(row.extensions_used, 0);
  assert.equal(row.sensitive_data, false);
  assert.equal(row.stripe_test_key_name, 'STRIPE_SECRET_KEY');
  assert.equal(row.stripe_live_key_name, 'STRIPE_LIVE_SECRET_KEY');
  assert.deepEqual(row.flags, {});
  assert.ok(row.created_at instanceof Date);
  // A4: the time it entered its stage defaults to now, and can never be empty.
  assert.ok(row.stage_entered_at instanceof Date);
  assert.ok(Math.abs(row.stage_entered_at.getTime() - row.created_at.getTime()) < 5000);
  assert.equal((await refused(() => sql()`UPDATE brain_projects SET stage_entered_at = NULL WHERE id = ${p.id}`)).code, '23502');
});

test('a run may carry the step ids of a routine, as a text array; a run with none has null', { skip }, async () => {
  const p = await project();
  const db = sql();
  const [routine] = await db`INSERT INTO brain_runs (project_id, role, status, step_id, step_ids) VALUES (${p.id}, 'cfo', 'running', 'routine', ${['sell-cfo-payments', 'sell-cfo-books']}) RETURNING step_ids`;
  assert.deepEqual(routine.step_ids, ['sell-cfo-payments', 'sell-cfo-books']);
  const [once] = await db`INSERT INTO brain_runs (project_id, role, status, step_id) VALUES (${p.id}, 'cfo', 'running', 'build-cfo-credits') RETURNING step_ids`;
  assert.equal(once.step_ids, null);
  const [col] = await db`SELECT data_type, udt_name, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'brain_runs' AND column_name = 'step_ids'`;
  assert.deepEqual({ ...col }, { data_type: 'ARRAY', udt_name: '_text', is_nullable: 'YES' });
  const [entered] = await db`SELECT data_type, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'brain_projects' AND column_name = 'stage_entered_at'`;
  assert.deepEqual({ ...entered }, { data_type: 'timestamp with time zone', is_nullable: 'NO' });
});

test('a project slug is unique', { skip }, async () => {
  const p = await project();
  const r = await refused(() => sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage) VALUES (${p.builderId}, ${p.slug}, ${newPaymentTag()}, 'discover')`);
  assert.equal(r.code, UNIQUE);
});

test('a project slug must be a lower-case DNS label', { skip }, async () => {
  const p = await project();
  const bad = ['Acme', 'acme_co', 'acme.co', 'acme/co', '-acme', 'acme-', 'a b', '', 'a'.repeat(64), 'acmé', 'acme\n'];
  for (const slug of bad) {
    const r = await refused(() => sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage) VALUES (${p.builderId}, ${slug}, ${newPaymentTag()}, 'intake')`);
    assert.deepEqual(r, { code: CHECK, constraint: 'brain_projects_slug_check' }, JSON.stringify(slug));
  }
  for (const slug of ['a', 'a1', 'acme-co-2', 'a'.repeat(63)]) await project({ slug });
});

test('a project needs a payment tag of the form ek_ and 16 hex characters, and no two projects share one', { skip }, async () => {
  const p = await project();
  const [{ payment_tag: tag }] = await sql()<{ payment_tag: string }[]>`SELECT payment_tag FROM brain_projects WHERE id = ${p.id}`;
  assert.match(tag, /^ek_[0-9a-f]{16}$/);
  const insert = (slug: string, payment_tag: string | null) => refused(() => sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage) VALUES (${p.builderId}, ${slug}, ${payment_tag}, 'intake')`);
  assert.equal((await refused(() => sql()`INSERT INTO brain_projects (builder_id, slug, stage) VALUES (${p.builderId}, 'no-tag', 'intake')`)).code, '23502');
  assert.equal((await insert('null-tag', null)).code, '23502');
  for (const bad of ['', p.slug, 'ek_', 'ek_123', 'EK_0123456789abcdef', 'ek_0123456789ABCDEF', 'ek_0123456789abcdeg', 'ek_0123456789abcdef0', 'xk_0123456789abcdef', 'ek_0123456789abcdef\n'])
    assert.deepEqual(await insert('bad-tag', bad), { code: CHECK, constraint: 'brain_projects_payment_tag_check' }, JSON.stringify(bad));
  // Unique across founders and slugs.
  const taken = await insert('same-tag', tag);
  assert.deepEqual([taken.code, taken.constraint], [UNIQUE, 'brain_projects_payment_tag_key']);
  for (let i = 0; i < 50; i++) assert.match(newPaymentTag(), /^ek_[0-9a-f]{16}$/);
  assert.equal(new Set(Array.from({ length: 200 }, newPaymentTag)).size, 200);
});

test('a project needs a builder that exists', { skip }, async () => {
  const r = await refused(() => sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage) VALUES (2147483000, 'no-builder', ${newPaymentTag()}, 'intake')`);
  assert.equal(r.code, '23503');
});

test('each project CHECK rejects a bad value: stage, extensions, delivery days, price, key names', { skip }, async () => {
  const p = await project();
  const db = sql();
  const cases: [string, () => Promise<unknown>][] = [
    ['brain_projects_stage_check', () => db`UPDATE brain_projects SET stage = 'launch' WHERE id = ${p.id}`],
    ['brain_projects_extensions_used_check', () => db`UPDATE brain_projects SET extensions_used = 3 WHERE id = ${p.id}`],
    ['brain_projects_extensions_used_check', () => db`UPDATE brain_projects SET extensions_used = -1 WHERE id = ${p.id}`],
    ['brain_projects_delivery_days_check', () => db`UPDATE brain_projects SET delivery_days = 0 WHERE id = ${p.id}`],
    ['brain_projects_price_cents_check', () => db`UPDATE brain_projects SET price_cents = -1 WHERE id = ${p.id}`],
    // A key column holds the NAME of an env var. Something shaped like a key value is refused.
    ['brain_projects_stripe_test_key_name_check', () => db`UPDATE brain_projects SET stripe_test_key_name = 'sk_test_notARealKey' WHERE id = ${p.id}`],
    ['brain_projects_stripe_live_key_name_check', () => db`UPDATE brain_projects SET stripe_live_key_name = 'rk_live_notARealKey' WHERE id = ${p.id}`],
    // And only a STRIPE_ name: a project can never point at another secret's env var.
    ['brain_projects_stripe_test_key_name_check', () => db`UPDATE brain_projects SET stripe_test_key_name = 'DATABASE_URL' WHERE id = ${p.id}`],
    ['brain_projects_stripe_live_key_name_check', () => db`UPDATE brain_projects SET stripe_live_key_name = 'DATABASE_URL' WHERE id = ${p.id}`],
    ['brain_projects_stripe_live_key_name_check', () => db`UPDATE brain_projects SET stripe_live_key_name = 'EARNKIT_AUTH_SECRET' WHERE id = ${p.id}`],
    ['brain_projects_stripe_test_key_name_check', () => db`UPDATE brain_projects SET stripe_test_key_name = 'STRIPE_' WHERE id = ${p.id}`],
    ['brain_projects_stripe_test_key_name_check', () => db`UPDATE brain_projects SET stripe_test_key_name = 'XSTRIPE_KEY' WHERE id = ${p.id}`],
    ['brain_projects_stripe_test_key_name_check', () => db`UPDATE brain_projects SET stripe_test_key_name = 'STRIPE_KEY\nDATABASE_URL' WHERE id = ${p.id}`],
  ];
  for (const [constraint, run] of cases) assert.deepEqual(await refused(run), { code: CHECK, constraint });
  for (const stage of ['discover', 'intake', 'validate', 'build', 'sell', 'deliver', 'killed'])
    await db`UPDATE brain_projects SET stage = ${stage} WHERE id = ${p.id}`;
  await db`UPDATE brain_projects SET extensions_used = 2, stripe_test_key_name = 'STRIPE_ACME_KEY_2', stripe_live_key_name = 'STRIPE_ACME_LIVE_KEY' WHERE id = ${p.id}`;
});

test('a currency is three lower-case letters, on a project (or null) and on a money row', { skip }, async () => {
  const p = await project();
  const db = sql();
  const money = (currency: string | null) =>
    db`INSERT INTO brain_money (project_id, kind, amount, currency, status) VALUES (${p.id}, 'payment', 4900, ${currency}, 'stated')`;
  for (const bad of ['USD', 'Usd', 'us', 'usdd', 'u$d', 'us1', '', ' usd', 'usd\n', 'dollars']) {
    assert.deepEqual(await refused(() => db`UPDATE brain_projects SET currency = ${bad} WHERE id = ${p.id}`), { code: CHECK, constraint: 'brain_projects_currency_check' }, JSON.stringify(bad));
    assert.deepEqual(await refused(() => money(bad)), { code: CHECK, constraint: 'brain_money_currency_check' }, JSON.stringify(bad));
  }
  for (const good of ['usd', 'eur', 'inr']) {
    await db`UPDATE brain_projects SET currency = ${good} WHERE id = ${p.id}`;
    await money(good);
  }
  // A project has no currency until its offer is set; a money row always has one.
  await db`UPDATE brain_projects SET currency = NULL WHERE id = ${p.id}`;
  assert.equal((await refused(() => money(null))).code, '23502');
});

test('each run CHECK rejects a bad value: role and status', { skip }, async () => {
  const p = await project();
  const db = sql();
  assert.deepEqual(
    await refused(() => db`INSERT INTO brain_runs (project_id, role, status) VALUES (${p.id}, 'ceo', 'running')`),
    { code: CHECK, constraint: 'brain_runs_role_check' });
  assert.deepEqual(
    await refused(() => db`INSERT INTO brain_runs (project_id, role, status) VALUES (${p.id}, 'chief', 'paused')`),
    { code: CHECK, constraint: 'brain_runs_status_check' });
  for (const role of ['chief', 'researcher', 'cto', 'growth', 'cfo'])
    for (const status of ['due', 'running', 'done', 'failed', 'overdue'])
      await db`INSERT INTO brain_runs (project_id, role, status, step_id, started_at) VALUES (${p.id}, ${role}, ${status}, 'intake-chief-brief', now())`;
  const [run] = await db`SELECT status, started_at, finished_at, cost FROM brain_runs WHERE project_id = ${p.id} LIMIT 1`;
  assert.ok(run.started_at instanceof Date);
  assert.equal(run.finished_at, null);
  assert.equal(run.cost, null);
});

test('each event CHECK rejects a bad value: state, source and an empty key', { skip }, async () => {
  const p = await project();
  const db = sql();
  const cases: [string, () => Promise<unknown>][] = [
    ['brain_events_state_check', () => db`INSERT INTO brain_events (project_id, type, state, source) VALUES (${p.id}, 'send', 'sent', 'trusted')`],
    ['brain_events_source_check', () => db`INSERT INTO brain_events (project_id, type, state, source) VALUES (${p.id}, 'send', 'done', 'founder')`],
    ['brain_events_idempotency_key_check', () => db`INSERT INTO brain_events (project_id, type, idempotency_key, state, source) VALUES (${p.id}, 'send', '', 'intended', 'trusted')`],
  ];
  for (const [constraint, run] of cases) assert.deepEqual(await refused(run), { code: CHECK, constraint });
  for (const state of ['intended', 'done', 'failed'])
    for (const source of ['trusted', 'untrusted'])
      await db`INSERT INTO brain_events (project_id, type, state, source) VALUES (${p.id}, 'note', ${state}, ${source})`;
});

test('an idempotency key is unique inside a project, free across projects, and events with no key never collide', { skip }, async () => {
  const [a, b] = [await project(), await project()];
  const db = sql();
  const add = (projectId: string, key: string | null) =>
    db`INSERT INTO brain_events (project_id, type, idempotency_key, state, source) VALUES (${projectId}, 'send', ${key}, 'intended', 'trusted')`;
  await add(a.id, 'send-1');
  assert.deepEqual(await refused(() => add(a.id, 'send-1')), { code: UNIQUE, constraint: 'brain_events_project_id_idempotency_key_key' });
  await add(a.id, 'send-2');
  await add(b.id, 'send-1');
  await add(a.id, null);
  await add(a.id, null);
  const [{ count }] = await db`SELECT count(*)::int AS count FROM brain_events WHERE project_id = ${a.id}`;
  assert.equal(count, 4);
  // The first row is the one kept: ON CONFLICT on the pair is usable by the report path.
  const again = await db`INSERT INTO brain_events (project_id, type, idempotency_key, state, source) VALUES (${a.id}, 'send', 'send-1', 'intended', 'trusted')
    ON CONFLICT (project_id, idempotency_key) DO NOTHING RETURNING id`;
  assert.equal(again.length, 0);
});

test('an event may name a run, and only a run that exists', { skip }, async () => {
  const p = await project();
  const db = sql();
  const [run] = await db`INSERT INTO brain_runs (project_id, role, status) VALUES (${p.id}, 'growth', 'running') RETURNING id`;
  await db`INSERT INTO brain_events (project_id, run_id, type, state, source, channel, payload) VALUES (${p.id}, ${run.id}, 'send', 'done', 'trusted', 'x_dm', ${db.json({ to: 'someone' })})`;
  const r = await refused(() => db`INSERT INTO brain_events (project_id, run_id, type, state, source) VALUES (${p.id}, 9007199254740000, 'send', 'done', 'trusted')`);
  assert.equal(r.code, '23503');
});

test('a Stripe object id is one money row, across projects; stated rows carry none and never collide', { skip }, async () => {
  const [a, b] = [await project(), await project()];
  const db = sql();
  const verified = (projectId: string, id: string) =>
    db`INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status) VALUES (${projectId}, ${id}, 'payment', 4900, 'usd', false, 'verified_test')`;
  const stated = (projectId: string) =>
    db`INSERT INTO brain_money (project_id, kind, amount, currency, status) VALUES (${projectId}, 'payment', 4900, 'usd', 'stated')`;
  await verified(a.id, 'ch_test_fixture_1');
  assert.deepEqual(await refused(() => verified(a.id, 'ch_test_fixture_1')), { code: UNIQUE, constraint: 'brain_money_stripe_object_id_key' });
  assert.deepEqual(await refused(() => verified(b.id, 'ch_test_fixture_1')), { code: UNIQUE, constraint: 'brain_money_stripe_object_id_key' });
  await stated(a.id);
  await stated(a.id);
  const [{ count }] = await db`SELECT count(*)::int AS count FROM brain_money WHERE project_id = ${a.id}`;
  assert.equal(count, 3);
  const [row] = await db`SELECT counts_as_proof FROM brain_money WHERE stripe_object_id = 'ch_test_fixture_1'`;
  assert.equal(row.counts_as_proof, false);
});

test('each money CHECK rejects a bad value: kind, status, amount, and the rules that tie status to Stripe', { skip }, async () => {
  const p = await project();
  const db = sql();
  const row = (o: { id?: string | null; kind?: string; amount?: number; livemode?: boolean | null; status?: string; proof?: boolean }) =>
    db`INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof)
       VALUES (${p.id}, ${o.id === undefined ? 'ch_' + Math.random().toString(36).slice(2) : o.id}, ${o.kind ?? 'payment'}, ${o.amount ?? 4900}, 'usd',
               ${o.livemode === undefined ? true : o.livemode}, ${o.status ?? 'verified'}, ${o.proof ?? false})`;
  const cases: [string, () => Promise<unknown>][] = [
    ['brain_money_kind_check', () => row({ kind: 'payout' })],
    ['brain_money_status_check', () => row({ status: 'paid' })],
    ['brain_money_amount_check', () => row({ amount: -1 })],
    // A stated row has no Stripe id; a verified one always has.
    ['brain_money_stated_has_no_stripe_id', () => row({ status: 'stated', livemode: null })],
    ['brain_money_stated_has_no_stripe_id', () => row({ id: null })],
    // verified is live mode, verified_test is test mode.
    ['brain_money_status_matches_livemode', () => row({ status: 'verified', livemode: false })],
    ['brain_money_status_matches_livemode', () => row({ status: 'verified_test', livemode: true })],
    ['brain_money_status_matches_livemode', () => row({ status: 'verified', livemode: null })],
    // Only a verified live row counts as proof.
    ['brain_money_proof_is_verified', () => row({ status: 'verified_test', livemode: false, proof: true })],
    ['brain_money_proof_is_verified', () => row({ id: null, status: 'stated', livemode: null, proof: true })],
  ];
  for (const [constraint, run] of cases) assert.deepEqual(await refused(run), { code: CHECK, constraint });
  for (const kind of ['payment', 'refund', 'dispute']) await row({ kind, proof: kind === 'payment' });
  await row({ status: 'verified_test', livemode: false });
  await row({ id: null, status: 'stated', livemode: null });
});

test('the indexes the brain reads by exist', { skip }, async () => {
  const rows = await sql()<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename LIKE 'brain\\_%'`;
  const have = new Set(rows.map((r) => r.indexname));
  for (const name of ['brain_projects_builder', 'brain_runs_project_role_status', 'brain_events_project_type', 'brain_events_run', 'brain_money_project'])
    assert.ok(have.has(name), name);
});

// Brain v2.0 task 7.
test('v2.0: a project gets the four settings at their defaults, and each CHECK holds', { skip }, async () => {
  const p = await project();
  const [row] = await sql()`SELECT time_zone, brief_time, usage_share_pct, usage_reset_dow, money_checked_on FROM brain_projects WHERE id = ${p.id}`;
  assert.deepEqual({ ...row }, { time_zone: 'Asia/Kolkata', brief_time: '09:30', usage_share_pct: 75, usage_reset_dow: 1, money_checked_on: null });
  const set = (column: string, value: string | number) => refused(() => sql()`UPDATE brain_projects SET ${sql()({ [column]: value })} WHERE id = ${p.id}`);
  for (const bad of ['9:30', '24:00', '09:60', '0930', '']) assert.equal((await set('brief_time', bad)).code, CHECK, bad);
  for (const bad of [9, 91, 0, 100]) assert.equal((await set('usage_share_pct', bad)).code, CHECK, String(bad));
  for (const bad of [-1, 7]) assert.equal((await set('usage_reset_dow', bad)).code, CHECK, String(bad));
  assert.equal((await set('time_zone', '')).code, CHECK);
  for (const [column, ok] of [['brief_time', '00:00'], ['brief_time', '23:59'], ['usage_share_pct', 10], ['usage_share_pct', 90], ['usage_reset_dow', 0], ['usage_reset_dow', 6], ['time_zone', 'America/New_York']] as const) {
    assert.deepEqual(await set(column, ok), {}, `${column} ${ok}`);
  }
});

test('v2.0: one day row per project and date; usage is a percent; a run takes one result per order per day', { skip }, async () => {
  const p = await project();
  const q = await project();
  const day = (projectId: string, date: string, over: Record<string, unknown> = {}) =>
    refused(() => sql()`INSERT INTO brain_days ${sql()({ project_id: projectId, day: date, served_at: new Date(), orders: sql().json([]), ...over } as never)}`);
  assert.deepEqual(await day(p.id, '2026-12-16'), {});
  assert.equal((await day(p.id, '2026-12-16')).code, UNIQUE);
  assert.deepEqual(await day(p.id, '2026-12-17'), {});
  assert.deepEqual(await day(q.id, '2026-12-16'), {});
  for (const over of [{ usage_start: -1 }, { usage_end: 100.5 }, { drafts: -1 }]) assert.equal((await day(p.id, '2026-12-18', over)).code, CHECK, JSON.stringify(over));
  const [row] = await sql()`SELECT day::text AS day, closed_at, held, usage_start, drafts, batch_sent_at, carried_from FROM brain_days WHERE project_id = ${p.id} AND day = '2026-12-16'`;
  assert.deepEqual({ ...row }, { day: '2026-12-16', closed_at: null, held: null, usage_start: null, drafts: 0, batch_sent_at: null, carried_from: null });
  const run = (date: string | null, order: string) => refused(() => sql()`INSERT INTO brain_runs (project_id, role, step_id, status, day) VALUES (${p.id}, 'cto', ${order}, 'done', ${date})`);
  assert.deepEqual(await run('2026-12-16', 'build-ship'), {});
  assert.equal((await run('2026-12-16', 'build-ship')).code, UNIQUE);
  assert.deepEqual(await run('2026-12-17', 'build-ship'), {});
  // v1 rows have no day and never collide.
  assert.deepEqual(await run(null, 'build-ship'), {});
  assert.deepEqual(await run(null, 'build-ship'), {});
});

test('v2.0: a reversed money row is refunded or disputed, nothing else', { skip }, async () => {
  const p = await project();
  const [m] = await sql()`INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof) VALUES (${p.id}, ${'ch_rev_' + p.id}, 'payment', 4900, 'usd', true, 'verified', true) RETURNING id, reversed`;
  assert.equal(m.reversed, null);
  for (const ok of ['refunded', 'disputed']) assert.deepEqual(await refused(() => sql()`UPDATE brain_money SET reversed = ${ok} WHERE id = ${m.id}`), {});
  assert.equal((await refused(() => sql()`UPDATE brain_money SET reversed = 'gone' WHERE id = ${m.id}`)).code, CHECK);
});

test('v2.0: the two carry-over statements: a discover row becomes intake; an open v1 run is closed and a row with a day is not', { skip }, async () => {
  const p = await project();
  const other = await project();
  await sql()`UPDATE brain_projects SET stage = 'discover' WHERE id = ${p.id}`;
  await sql()`UPDATE brain_projects SET stage = 'build' WHERE id = ${other.id}`;
  const run = async (status: string, day: string | null, order: string) =>
    (await sql()`INSERT INTO brain_runs (project_id, role, step_id, status, outcome, day) VALUES (${p.id}, 'cto', ${order}, ${status}, ${status === 'done' ? 'done' : null}, ${day}) RETURNING id`)[0].id as string;
  const open = [await run('due', null, 'a'), await run('running', null, 'b'), await run('overdue', null, 'c')];
  const done = await run('done', null, 'd');
  const failed = await run('failed', null, 'e');
  const v2 = await run('running', '2026-12-16', 'f');
  await sql().unsafe(SCHEMA);
  await sql().unsafe(SCHEMA);
  const stage = async (id: string) => (await sql()`SELECT stage FROM brain_projects WHERE id = ${id}`)[0].stage;
  assert.deepEqual([await stage(p.id), await stage(other.id)], ['intake', 'build']);
  const rows = await sql()<{ id: string; status: string; outcome: string | null }[]>`SELECT id, status, outcome FROM brain_runs WHERE project_id = ${p.id} ORDER BY id`;
  const by = new Map(rows.map((r) => [r.id, [r.status, r.outcome]]));
  for (const id of open) assert.deepEqual(by.get(id), ['failed', 'superseded']);
  assert.deepEqual([by.get(done), by.get(failed), by.get(v2)], [['done', 'done'], ['failed', null], ['running', null]]);
});

test('Brain v2.1: a person is once on a project, a payment is matched to one person, and the checks hold', { skip }, async () => {
  const p = await project();
  const db = sql();
  const add = (person: string, more: Record<string, unknown> = {}) => refused(() => db`INSERT INTO brain_people ${db({ builder_id: p.builderId, project_id: p.id, person, status: 'suggested', ...more } as never)}`);
  await db`INSERT INTO brain_people (builder_id, project_id, person, status) VALUES (${p.builderId}, ${p.id}, 'ada', 'suggested')`;
  assert.deepEqual([(await add('ada')).code, (await add('ada')).constraint], [UNIQUE, 'brain_people_project_id_person_key']);
  assert.equal((await add('')).constraint, 'brain_people_person_check');
  assert.equal((await add('x'.repeat(101))).constraint, 'brain_people_person_check');
  assert.equal((await add('bob', { status: 'skipped' })).constraint, 'brain_people_status_check');
  assert.equal((await add('bob', { source: 'phone' })).constraint, 'brain_people_source_check');
  assert.equal((await add('bob', { known: 'hot' })).constraint, 'brain_people_known_check');
  assert.equal((await add('bob', { why: 'w'.repeat(91) })).constraint, 'brain_people_why_check');
  const [m] = await db`INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof) VALUES (${p.id}, ${'ch_PEOPLE_' + p.id}, 'payment', 4900, 'usd', true, 'verified', true) RETURNING id`;
  await db`INSERT INTO brain_people (builder_id, project_id, person, status, money_id) VALUES (${p.builderId}, ${p.id}, 'cy', 'paid', ${m.id})`;
  assert.deepEqual([(await add('dee', { status: 'paid', money_id: m.id })).code, (await add('dee', { status: 'paid', money_id: m.id })).constraint], [UNIQUE, 'brain_people_money_id_key']);
  const [col] = await db`SELECT people_off FROM brain_projects WHERE id = ${p.id}`;
  assert.deepEqual(col.people_off, {});
});

test('Brain v2.1: the copy reads an old value the way person() does, keeps a skip whatever the send beside it, and counts a v2.0 reply stamped as a first message', { skip }, async () => {
  const p = await project();
  const db = sql();
  const old = (type: string, payload: Record<string, unknown>, channel: string | null = null) =>
    db`INSERT INTO brain_events (project_id, type, state, source, channel, payload, created_at) VALUES (${p.id}, ${type}, 'done', 'trusted', ${channel}, ${db.json(payload as never)}, '2026-12-01T05:00:00Z')`;
  const raws = ['https://X.com/Bob/', 'x.com/dave?s=20', 'Frank <frank@example.com>', '  @Ada ', 'MAILTO:Eve@Example.com', 'bob2\n', "\tcarl", 'two words', 'https://www.linkedin.com/in/Zed/?x=1', 'http://mobile.twitter.com/@@gil/', 'a'.repeat(61), 'Name <x.com/hank/> ',
    'ida ', 'x.com/Jo#frag', 'twitter.com/kim/', '@', 'x.com/', "\u00A0lee\u00A0", 'm\u200Bia', 'ne\u00ADd', '\uFF41my', '\u0430da', 'm.twitter.com/Oz', 'x.com/pat/status/1', 'x.com//quin', 'ray.', 'sue,', 'x.com/tom.', '\u202Euma', 'vic%20', 'a'.repeat(60),
    'a:/onesl', 'http:/x.com/twosl', 'pat@b.com/x', 'https://quinn@b.com/path', 'ron@b.com/', 'm.smith@gmail.com', 'smith@gmail.com', 'www.jones@example.com', 'mobile.dev@example.com', 'm.wes', 'www.x.com/xan', 'https://mobile.x.com/yul', 'https://m.zed@example.com', 'www.linkedin.com/in/abe', 'https://www.x.com?a=b@c/d'];
  for (const r of raws) await old('list_mark', { recipient: r, mark: 'skip' });
  // A skip beside a send with a channel too long to keep, and a reply that v2.0 counted as a first message.
  await old('list_mark', { recipient: 'longchan', mark: 'skip' });
  await old('send', { recipient: 'longchan', kind: 'first' }, 'c'.repeat(41));
  await old('send', { recipient: 'replied_first', kind: 'reply', counts_as_first: true }, 'email');
  await old('send', { recipient: 'plain_reply', kind: 'reply' }, 'email');
  await db.unsafe(SCHEMA);
  const rows = await db<{ person: string; skipped: boolean; sent: boolean; channel: string | null }[]>`SELECT person, skipped_at IS NOT NULL AS skipped, sent_at IS NOT NULL AS sent, channel FROM brain_people WHERE project_id = ${p.id}`;
  const skipped = new Set(rows.filter((r) => r.skipped).map((r) => r.person));
  // Every old skip that person() still reads as a person is a skip row under exactly that value.
  const expected = new Set(raws.map((r) => person(r)).filter((x) => x !== ''));
  expected.add('longchan');
  assert.deepEqual([...skipped].sort(), [...expected].sort());
  assert.equal(expected.has('ada') && expected.has('lee') && expected.has('mia') && expected.has('amy') && expected.has('oz') && expected.has('pat') && expected.has('tom') && expected.has('uma'), true);
  // Security: an email keeps its local part, so two people stay two.
  assert.equal(skipped.has('m.smith@gmail.com') && skipped.has('smith@gmail.com') && skipped.has('xan') && skipped.has('yul') && skipped.has('m.wes'), true);
  const by = Object.fromEntries(rows.map((r) => [r.person, r]));
  assert.deepEqual([by.longchan.sent, by.longchan.channel, by.replied_first.sent, by.replied_first.channel, by.plain_reply], [true, null, true, 'email', undefined]);
  await db.unsafe(SCHEMA);
  assert.equal((await db`SELECT count(*)::int AS n FROM brain_people WHERE project_id = ${p.id}`)[0].n, rows.length);
});

test('Brain v2.1: old skip marks and sent first messages become people rows in the person form, once', { skip }, async () => {
  const p = await project();
  const db = sql();
  const old = (type: string, payload: Record<string, unknown>, state = 'done', source = 'trusted') =>
    db`INSERT INTO brain_events (project_id, type, state, source, channel, payload, created_at) VALUES (${p.id}, ${type}, ${state}, ${source}, ${type === 'send' ? 'x_dm' : null}, ${db.json(payload as never)}, '2026-12-01T05:00:00Z')`;
  await old('list_mark', { recipient: 'https://X.com/Bob/', mark: 'skip' });
  await old('list_mark', { recipient: 'Frank <frank@example.com>', mark: 'skip' });
  await old('list_mark', { recipient: 'went', mark: 'go' });
  await old('list_mark', { recipient: 'two words', mark: 'skip' });
  await old('list_mark', { recipient: 'notmine', mark: 'skip' }, 'done', 'untrusted');
  await old('send', { recipient: 'x.com/dave?s=20', kind: 'first' });
  await old('send', { recipient: '@Dave', kind: 'follow_up' });
  await old('send', { recipient: 'mailto:Gina@Example.com' });
  await old('send', { recipient: 'https://www.twitter.com/Bob', kind: 'first' });
  await old('send', { recipient: 'failed_one', kind: 'first' }, 'failed');
  await old('send', { recipient: 'drafted_one', kind: 'first' }, 'intended');
  const rows = () => db<{ person: string; status: string; sent: boolean; skipped: boolean; channel: string | null; builder_id: number }[]>`
    SELECT person, status, sent_at IS NOT NULL AS sent, skipped_at IS NOT NULL AS skipped, channel, builder_id FROM brain_people WHERE project_id = ${p.id} ORDER BY person`;
  await db.unsafe(SCHEMA);
  const first = await rows();
  assert.deepEqual(first.map((r) => [r.person, r.status, r.sent, r.skipped, r.channel]), [
    ['bob', 'sent', true, true, 'x_dm'],
    ['dave', 'sent', true, false, 'x_dm'],
    ['frank@example.com', 'suggested', false, true, null],
    ['gina@example.com', 'sent', true, false, 'x_dm'],
  ]);
  assert.ok(first.every((r) => r.builder_id === p.builderId));
  // A row the list already holds is never written over.
  await db`UPDATE brain_people SET status = 'replied' WHERE project_id = ${p.id} AND person = 'dave'`;
  await db.unsafe(SCHEMA);
  assert.deepEqual((await rows()).map((r) => r.status), ['sent', 'replied', 'suggested', 'sent']);
});
