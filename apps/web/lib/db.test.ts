import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sql, migrate } from './db'
import { isTestDb, assertTestDb, dropKitForTests, resetKitForTests } from './test-db'

const runDb = isTestDb()

test('guard accepts only a local earnkit_test or earnkit_test_<suffix> database', () => {
  assert.equal(isTestDb('postgresql://localhost:5432/earnkit_test'), true)
  assert.equal(isTestDb('postgresql://localhost:5432/earnkit_test?x=1'), true)
  assert.equal(isTestDb('postgresql://earnkit_test:pw@prod.example.com/prod'), false)
  assert.equal(isTestDb('postgresql://h/prod?db=earnkit_test'), false)
  assert.equal(isTestDb('postgresql://h/earnkit_test_prod'), false)
  assert.equal(isTestDb('postgresql://localhost:5432/earnkit_test_v703'), true)
  assert.equal(isTestDb('postgresql://127.0.0.1:5432/earnkit_test_b2'), true)
  // The name pattern alone is not enough: a remote host never passes.
  assert.equal(isTestDb('postgresql://db.example.com:5432/earnkit_test'), false)
  assert.equal(isTestDb('postgresql://db.example.com:5432/earnkit_test_prod'), false)
  assert.equal(isTestDb('postgresql://localhost:5432/earnkit_test-x'), false)
  assert.equal(isTestDb(null), false)
  assert.equal(isTestDb('not a url'), false)
  assert.throws(() => assertTestDb('postgresql://h/prod'))
})

test('migrate is idempotent', { skip: !runDb }, async () => {
  await dropKitForTests()
  assert.deepEqual(await migrate(), ['001_kit.sql', '002_x_misses.sql', '003_x_profiles_handle.sql', '004_payout_name.sql', '005_refresh_attempted_at.sql', '006_x_spend_day.sql', '007_bookings.sql', '008_operator_txs.sql', '009_payout_via.sql', '010_audience.sql', '011_notifications.sql', '012_request_first.sql', '013_request_rules.sql', '014_offers.sql', '015_lock_on_yes.sql', '016_reply_quote.sql', '017_calls.sql', '018_call_notices.sql', '019_intros.sql'])
  assert.deepEqual(await migrate(), [])
  // Each file is idempotent on its own too (re-running 007 or 008 changes nothing).
  for (const f of ['007_bookings.sql', '008_operator_txs.sql', '009_payout_via.sql', '010_audience.sql', '011_notifications.sql', '012_request_first.sql', '013_request_rules.sql', '014_offers.sql', '015_lock_on_yes.sql', '016_reply_quote.sql', '017_calls.sql', '018_call_notices.sql', '019_intros.sql']) await sql.unsafe(readFileSync(new URL(`../db/migrations/${f}`, import.meta.url), 'utf8'))
  for (const t of ['creators', 'x_profiles', 'x_spend', 'x_spend_day', 'x_misses', 'events', 'migrations', 'bookings', 'booking_events', 'go_clicks', 'operator_txs', 'notifications', 'call_wants', 'intro_people', 'intro_addresses', 'intros', 'intro_emails']) {
    const [r] = await sql`select to_regclass(${'kit.' + t}) as t`
    assert.equal(r.t, t)
  }
  await resetKitForTests()
})

test('concurrent migrate calls do not race', { skip: !runDb }, async () => {
  await dropKitForTests()
  const out = await Promise.all([migrate(), migrate(), migrate()])
  assert.equal(out.flat().length, 19)
})

test('a migration waits its turn: an action holding a booking and then reading creators is never stopped', { skip: !runDb }, async () => {
  await migrate()
  await sql`delete from kit.migrations where name = '017_calls.sql'`
  let holding = () => {}
  const held = new Promise<void>((r) => { holding = r })
  const action = sql.begin(async (tx) => {
    await tx`lock table kit.bookings in row exclusive mode`
    holding()
    await new Promise((r) => setTimeout(r, 1800))
    return (await tx`select count(*)::int as n from kit.creators`).length
  })
  await held
  const [applied, read] = await Promise.all([migrate(), action])
  assert.deepEqual(applied, ['017_calls.sql'])
  assert.equal(read, 1)
})

test('016 turns quote on for creators from before it, once, and allows both new formats on bookings', { skip: !runDb }, async () => {
  await migrate()
  await resetKitForTests()
  // A row as it stood before 016: the old default, and one with podcast too.
  await sql`insert into kit.creators (x_user_id, handle, handle_lc, formats_on) values ('m1', 'old', 'old', '{post,video}'), ('m2', 'pod', 'pod', '{post,podcast}'), ('m3', 'has', 'has', '{reply,post}')`
  const body = readFileSync(new URL('../db/migrations/016_reply_quote.sql', import.meta.url), 'utf8')
  await sql.unsafe(body)
  const rows = await sql`select handle, formats_on from kit.creators order by handle`
  assert.deepEqual(rows.map((r) => [r.handle, r.formats_on]), [
    ['has', ['reply', 'post', 'quote']],
    ['old', ['post', 'video', 'quote']],
    ['pod', ['post', 'podcast', 'quote']],
  ])
  // Re-running adds nothing twice.
  await sql.unsafe(body)
  const [old] = await sql`select formats_on from kit.creators where handle = 'old'`
  assert.deepEqual(old.formats_on, ['post', 'video', 'quote'])
  // Turned off later, it stays off: a deploy runs migrate() again and 016 is already recorded.
  await sql`update kit.creators set formats_on = '{post}' where handle = 'old'`
  assert.deepEqual(await migrate(), [])
  assert.deepEqual((await sql`select formats_on from kit.creators where handle = 'old'`)[0].formats_on, ['post'])
  const [d] = await sql`select column_default from information_schema.columns where table_schema = 'kit' and table_name = 'creators' and column_name = 'formats_on'`
  assert.match(d.column_default, /\{post,video,quote\}/)
  const cols = await sql`select table_name, column_name from information_schema.columns where table_schema = 'kit'
    and ((table_name = 'creators' and column_name in ('price_reply', 'price_quote')) or (table_name = 'bookings' and column_name in ('target_post_id', 'target_url')))
    order by table_name, column_name`
  assert.deepEqual(cols.map((c) => `${c.table_name}.${c.column_name}`), ['bookings.target_post_id', 'bookings.target_url', 'creators.price_quote', 'creators.price_reply'])
  const checks = await sql`select pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'kit.bookings'::regclass and contype = 'c' and conname = 'bookings_format_check'`
  assert.equal(checks.length, 1)
  for (const f of ['post', 'video', 'podcast', 'reply', 'quote']) assert.match(checks[0].def, new RegExp(`'${f}'`))
  // 016 on its own puts back the check without 'call': run 017 again, as a deploy's order has it.
  await sql.unsafe(readFileSync(new URL('../db/migrations/017_calls.sql', import.meta.url), 'utf8'))
  await resetKitForTests()
})

test('017 allows call bookings, their four flag reasons, and only a valid call profile', { skip: !runDb }, async () => {
  await migrate()
  await resetKitForTests()
  const checks = (await sql`select conname, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'kit.bookings'::regclass and contype = 'c'`).map((c) => [c.conname as string, c.def as string])
  const def = (n: string) => checks.filter(([name]) => name === n).map(([, d]) => d)
  assert.equal(def('bookings_format_check').length, 1)
  for (const f of ['post', 'video', 'podcast', 'reply', 'quote', 'call']) assert.match(def('bookings_format_check')[0], new RegExp(`'${f}'`))
  for (const f of ['deleted', 'missing_must_have', 'wrong_account', 'broke_must_have', 'no_show', 'other', 'had_call', 'time_not_agreed']) assert.match(def('bookings_flag_reason_check')[0], new RegExp(`'${f}'`))

  const [a] = await sql`insert into kit.creators (x_user_id, handle, handle_lc) values ('c1', 'one', 'one') returning id, call_on, call_price`
  const [b] = await sql`insert into kit.creators (x_user_id, handle, handle_lc) values ('c2', 'two', 'two') returning id`
  assert.deepEqual([a.call_on, a.call_price], [false, null])
  const set = (cols: Record<string, unknown>) => sql`update kit.creators set ${sql(cols as never)} where id = ${a.id}`
  for (const bad of [{ call_on: true }, { call_price: 49 }, { call_price: 100001 }, { call_roles: [] }, { call_roles: ['founder', 'investor', 'creator'] }, { call_roles: ['boss'] }, { call_for: [] }, { call_for: ['chat'] }, { call_not_for: ['spam'] }])
    await assert.rejects(Promise.resolve(set(bad)), { code: '23514' }, JSON.stringify(bad))
  await set({ call_on: true, call_price: 200, call_roles: ['founder', 'investor'], call_for: ['pitch'], call_not_for: [] })

  const book = (o: { format?: string; topic?: string | null; brief?: string; waived?: boolean }) => sql`
    insert into kit.bookings (chain_id, code, creator_id, founder_id, format, brief, price_cents, fee_cents, total_cents, fee_waived, call_topic)
    values (84532, ${`c${Math.random()}`}, ${a.id}, ${b.id}, ${o.format ?? 'call'}, ${o.brief ?? 'x'}, 20000, 5000, 25000, ${o.waived ?? false}, ${o.topic === undefined ? 'pitch' : o.topic})`
  for (const bad of [{ topic: 'chat' }, { topic: null }, { topic: null, waived: true, brief: 'x'.repeat(900) }, { format: 'post' }, { brief: 'x'.repeat(281) }, { waived: true }, { format: 'lunch' }])
    await assert.rejects(Promise.resolve(book(bad)), { code: '23514' }, JSON.stringify(bad))
  await book({ brief: 'x'.repeat(280) })
  await book({ format: 'post', topic: null, brief: 'x'.repeat(900), waived: true })
  await assert.rejects(Promise.resolve(sql`insert into kit.call_wants (wants) values (${'x'.repeat(141)})`), { code: '23514' })
  await resetKitForTests()
})

after(async () => {
  if (runDb) await sql.end()
})
