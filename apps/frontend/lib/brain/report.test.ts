/**
 * Brain v1 A5: `report`. The run is closed with its outcome, cost and next_due; events are stored in order, each
 * with its own result; a side effect goes `intended` then `done` under one key; and a retry writes nothing twice.
 * The checkins here are the real `checkin`.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { MORE_NOW_LINE, ROUTINE, checkin, type CheckinReply } from './checkin';
import { playbookVersion, stepsFor, type Role, type Stage } from './playbook';
import { PERCENT_LINE, ALREADY_RECORDED, COST_MAX_BYTES, EVENTS_MAX, INTENDED_FIRST, PAYLOAD_MAX_BYTES, readEvent, report, unstorable, type ReportRefusal, type ReportReply } from './report';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

/** A Wednesday. */
const NOW = new Date('2026-12-09T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number): Date => new Date(NOW.getTime() + ms);

let n = 0;
const founder = async (): Promise<number> => {
  n++;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${880000 + n}, ${'brain-report-' + n}) RETURNING id`;
  return b.id as number;
};
type Seeded = { builderId: number; id: string; slug: string };
async function seed(stage: Stage, over: { builderId?: number } = {}): Promise<Seeded> {
  const builderId = over.builderId ?? (await founder());
  n++;
  const slug = `report-${stage}-${n}`;
  const [p] = await sql()`
    INSERT INTO brain_projects (builder_id, slug, stage, stage_entered_at) VALUES (${builderId}, ${slug}, ${stage}, ${at(-10 * DAY)}) RETURNING id`;
  return { builderId, id: p.id as string, slug };
}
const send = (p: Seeded, args: Record<string, unknown>, now: Date = NOW) => report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, ...args });
async function ok(p: Seeded, args: Record<string, unknown>, now: Date = NOW): Promise<ReportReply> {
  const r = await send(p, { role: 'chief', outcome: 'done', ...args }, now);
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
}
async function refused(p: Seeded, args: Record<string, unknown>, now: Date = NOW): Promise<ReportRefusal> {
  const r = await send(p, { role: 'chief', outcome: 'done', ...args }, now);
  assert.equal(isRefused(r), true, JSON.stringify(r));
  return r as ReportRefusal;
}
async function check(p: Seeded, role: Role, now: Date = NOW): Promise<CheckinReply> {
  const r = await checkin({ builderId: p.builderId, installationId: 1, now }, { role, project: p.slug });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as CheckinReply;
}
type Ev = { id: string; run_id: string; type: string; idempotency_key: string | null; state: string; source: string; channel: string | null; payload: Record<string, unknown>; created_at: Date };
/** The project's events, without the brain's own `checkin` and `report` rows and the seeded `founder_yes`. */
const eventsOf = (p: Seeded) =>
  sql()<Ev[]>`SELECT id, run_id, type, idempotency_key, state, source, channel, payload, created_at FROM brain_events
              WHERE project_id = ${p.id} AND type NOT IN ('checkin', 'report', 'founder_yes') ORDER BY id`;
type RunRow = { id: string; role: string; step_id: string | null; status: string; outcome: string | null; next_due: Date | null; finished_at: Date | null; cost: Record<string, unknown> | null; playbook_version: string | null };
const runsOf = (p: Seeded) =>
  sql()<RunRow[]>`SELECT id, role, step_id, status, outcome, next_due, finished_at, cost, playbook_version FROM brain_runs WHERE project_id = ${p.id} ORDER BY id`;
const counts = async (p: Seeded) => {
  const [r] = await sql()`SELECT (SELECT count(*)::int FROM brain_runs WHERE project_id = ${p.id}) AS runs, (SELECT count(*)::int FROM brain_events WHERE project_id = ${p.id}) AS events`;
  return r as unknown as { runs: number; events: number };
};
/** The founder's standing OK, seeded as a row: the basis a deploy names (guards.ts, A6). Its id. */
async function standing(p: Seeded): Promise<string> {
  const [e] = await sql()`
    INSERT INTO brain_events (project_id, type, state, source, payload, created_at)
    VALUES (${p.id}, 'founder_yes', 'done', 'trusted', ${sql().json({ gate: 'standing_ok', quote: 'act inside the limits' })}, ${at(-DAY)}) RETURNING id`;
  return String(e.id);
}
const deploy = (basis: string, key: string, state: string, more: Record<string, unknown> = {}) => ({ type: 'deploy', idempotency_key: key, state, basis, ...more });

test('a report closes the run it was served: outcome, cost, next_due and a report event', { skip }, async () => {
  const p = await seed('validate');
  const c = await check(p, 'chief');
  assert.equal(c.step_id, 'validate-chief-handoff');
  const r = await ok(p, { run_id: c.run_id, note: 'handed the offer over', cost: { tokens: 1200, usd: 0.04, source: 'grok', grok_pct_after: 31 } }, at(HOUR));
  assert.deepEqual(r.project, { slug: p.slug, stage: 'validate' });
  assert.equal(r.role, 'chief');
  assert.equal(r.run_id, c.run_id);
  assert.equal(r.outcome, 'done');
  // A4 fix round S1: the Chief's next once step waits, so the next checkin is now.
  assert.equal(r.next_due, at(HOUR).toISOString());
  assert.deepEqual([r.more_now, r.agent_note], [true, MORE_NOW_LINE]);
  assert.deepEqual(r.events, []);
  assert.equal(r.already_reported, undefined);
  const [run] = await runsOf(p);
  assert.equal(run.status, 'done');
  assert.equal(run.outcome, 'done');
  assert.equal(run.finished_at?.toISOString(), at(HOUR).toISOString());
  assert.equal(run.next_due?.toISOString(), at(HOUR).toISOString());
  assert.deepEqual(run.cost, { tokens: 1200, usd: 0.04, source: 'grok', grok_pct_after: 31 });
  const [own] = await sql()`SELECT payload, source, state, run_id, created_at FROM brain_events WHERE project_id = ${p.id} AND type = 'report'`;
  assert.deepEqual(own.payload, { role: 'chief', step_id: 'validate-chief-handoff', outcome: 'done', note: 'handed the offer over' });
  assert.equal(String(own.run_id), c.run_id);
  assert.equal(own.created_at.toISOString(), at(HOUR).toISOString());

  // Blocked and failed close the run as failed; a role with a daily step is due in a day, whatever the table says
  // (S1), and a failed step is not asked for again at once; a role with no cadence has no next_due.
  const g = await check(p, 'growth');
  const blocked = await ok(p, { role: 'growth', run_id: g.run_id, outcome: 'blocked' });
  assert.equal(blocked.outcome, 'blocked');
  const growthRun = (await runsOf(p)).find((x) => x.id === g.run_id)!;
  assert.equal(growthRun.status, 'failed');
  assert.equal(growthRun.outcome, 'blocked');
  assert.equal(growthRun.cost, null);
  const s = await seed('sell');
  const cto = await check(s, 'cto');
  const weekly = await ok(s, { role: 'cto', outcome: 'failed' });
  assert.equal(weekly.run_id, cto.run_id);
  assert.equal(weekly.next_due, at(DAY).toISOString());
  assert.equal('more_now' in weekly, false);
  // A weekly-only role (the CTO in deliver) is due in 7 days.
  const dl = await seed('deliver');
  await check(dl, 'cto');
  assert.equal((await ok(dl, { role: 'cto' })).next_due, at(7 * DAY).toISOString());
  assert.equal((await runsOf(s))[0].status, 'failed');
  const d = await seed('discover');
  const none = await ok(d, { role: 'cto' });
  assert.equal(none.next_due, null);
  assert.equal(typeof none.next_due_reason, 'string');
});

test('a report with no run_id closes the running run, and with none open makes its own run', { skip }, async () => {
  const p = await seed('validate');
  const c = await check(p, 'chief');
  const r = await ok(p, {});
  assert.equal(r.run_id, c.run_id);
  // Nothing is running now: an approval reported outside a step gets a run with no step.
  const adhoc = await ok(p, { events: [{ type: 'legal_note', payload: { note: 'checked' } }] }, at(60_000));
  assert.notEqual(adhoc.run_id, c.run_id);
  const runs = await runsOf(p);
  assert.equal(runs.length, 2);
  assert.equal(runs[1].step_id, null);
  assert.equal(runs[1].status, 'done');
  assert.equal(runs[1].playbook_version, playbookVersion());
  const [e] = await eventsOf(p);
  assert.equal(String(e.run_id), adhoc.run_id);
  assert.equal(e.state, 'done');
  assert.equal(e.source, 'trusted');
  assert.equal(e.created_at.toISOString(), at(60_000).toISOString());
  assert.deepEqual(adhoc.events, [{ index: 0, type: 'legal_note', result: 'stored', duplicate: false, event_id: String(e.id) }]);

  // A step_id picks the open run of that step; with no such run nothing is written.
  const g = await check(p, 'growth');
  const before = await counts(p);
  const miss = await refused(p, { role: 'growth', step_id: 'validate-growth-nope' });
  assert.equal(miss.reason, 'no_run');
  assert.deepEqual(await counts(p), before);
  assert.equal((await ok(p, { role: 'growth', step_id: g.step_id })).run_id, g.run_id);
  // A run of an earlier stage entry is not picked up.
  const q = await seed('validate');
  const old = await check(q, 'chief');
  await sql()`UPDATE brain_projects SET stage_entered_at = ${at(HOUR)} WHERE id = ${q.id}`;
  assert.notEqual((await ok(q, {}, at(2 * HOUR))).run_id, old.run_id);
});

test('duplicate idempotency key returns duplicate true and does not double-write', { skip }, async () => {
  const p = await seed('build');
  const yes = await standing(p);
  const first = await ok(p, { role: 'cto', events: [deploy(yes, 'deploy-1', 'intended', { payload: { target: 'railway' } })] });
  assert.equal(first.events[0].result, 'stored');
  assert.equal(first.events[0].duplicate, false);
  const before = await counts(p);
  const again = await ok(p, { role: 'cto', events: [deploy(yes, 'deploy-1', 'intended', { payload: { target: 'somewhere else' } })] }, at(60_000));
  assert.deepEqual(again.events, [{ index: 0, type: 'deploy', result: 'duplicate', duplicate: true, event_id: first.events[0].event_id, reason: ALREADY_RECORDED }]);
  assert.match(again.events[0].reason!, /already recorded; do not act again/);
  const rows = await eventsOf(p);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].payload, { target: 'railway' });
  assert.equal(rows[0].state, 'intended');
  // Only the second report's own run and report event were added.
  assert.deepEqual(await counts(p), { runs: before.runs + 1, events: before.events + 1 });

  // Twice in one report: the first is stored, the second is the duplicate.
  const both = await ok(p, { role: 'cto', events: [deploy(yes, 'deploy-2', 'intended'), deploy(yes, 'deploy-2', 'intended')] });
  assert.deepEqual(both.events.map((e) => [e.result, e.duplicate]), [['stored', false], ['duplicate', true]]);
  // A plain event with a key follows the same rule; without a key every one is stored.
  const plain = await ok(p, { role: 'cto', events: [{ type: 'qa_result', idempotency_key: 'qa-1' }, { type: 'qa_result', idempotency_key: 'qa-1' }, { type: 'qa_result' }, { type: 'qa_result' }] });
  assert.deepEqual(plain.events.map((e) => e.result), ['stored', 'duplicate', 'stored', 'stored']);
  // Another project may use the same key.
  const other = await seed('build');
  assert.equal((await ok(other, { role: 'cto', events: [deploy(await standing(other), 'deploy-1', 'intended')] })).events[0].result, 'stored');
});

test('done without intended is rejected', { skip }, async () => {
  const p = await seed('build');
  const yes = await standing(p);
  const r = await ok(p, { role: 'cto', events: [deploy(yes, 'never-intended', 'done'), deploy(yes, 'never-intended-2', 'failed')] });
  assert.deepEqual(r.events, [
    { index: 0, type: 'deploy', result: 'rejected', reason: INTENDED_FIRST },
    { index: 1, type: 'deploy', result: 'rejected', reason: INTENDED_FIRST },
  ]);
  assert.equal(INTENDED_FIRST, 'report intended first');
  assert.equal((await eventsOf(p)).length, 0);
  // The run is still closed: one rejected event undoes nothing else.
  assert.equal((await runsOf(p))[0].status, 'done');
});

test('intended then done updates one row; done twice is a duplicate; a different type on the same key is rejected', { skip }, async () => {
  const p = await seed('build');
  const yes = await standing(p);
  const a = await ok(p, { role: 'cto', events: [deploy(yes, 'd-1', 'intended', { payload: { target: 'railway' }, channel: 'other' })] });
  const done = await ok(p, { role: 'cto', events: [deploy(yes, 'd-1', 'done', { payload: { ignored: true } })] }, at(HOUR));
  assert.deepEqual(done.events, [{ index: 0, type: 'deploy', result: 'stored', duplicate: false, event_id: a.events[0].event_id }]);
  let rows = await eventsOf(p);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, 'done');
  assert.deepEqual(rows[0].payload, { target: 'railway', done_at: at(HOUR).toISOString() });
  assert.equal(String(rows[0].run_id), a.run_id);
  assert.equal(rows[0].channel, 'other');

  const twice = await ok(p, { role: 'cto', events: [deploy(yes, 'd-1', 'done'), deploy(yes, 'd-1', 'failed'), deploy(yes, 'd-1', 'intended')] }, at(2 * HOUR));
  assert.deepEqual(twice.events.map((e) => [e.result, e.duplicate, e.reason]), [
    ['duplicate', true, ALREADY_RECORDED],
    ['rejected', undefined, 'already recorded as done'],
    ['duplicate', true, ALREADY_RECORDED],
  ]);
  rows = await eventsOf(p);
  assert.deepEqual(rows[0].payload, { target: 'railway', done_at: at(HOUR).toISOString() });

  // failed is stamped the same way.
  await ok(p, { role: 'cto', events: [deploy(yes, 'd-2', 'intended')] });
  await ok(p, { role: 'cto', events: [deploy(yes, 'd-2', 'failed')] }, at(HOUR));
  rows = await eventsOf(p);
  assert.equal(rows[1].state, 'failed');
  assert.deepEqual(rows[1].payload, { failed_at: at(HOUR).toISOString() });

  // The key belongs to the type that took it.
  const cross = await ok(p, {
    role: 'cto',
    events: [{ type: 'post', idempotency_key: 'd-1', state: 'intended', basis: yes }, { type: 'post', idempotency_key: 'd-1', state: 'done' }, { type: 'qa_result', idempotency_key: 'd-1' }],
  });
  for (const e of cross.events) {
    assert.equal(e.result, 'rejected');
    assert.match(e.reason!, /already used by a deploy event/);
  }
  assert.equal((await eventsOf(p)).length, 2);
});

test('events are read one by one: a bad one is rejected and the rest are stored in order', { skip }, async () => {
  const p = await seed('sell');
  const r = await ok(p, {
    role: 'growth',
    events: [
      { type: 'reply_seen', source: 'untrusted', payload: { text: 'hello' } },
      { type: 'Bad Type' },
      { type: 'deploy' },
      { type: 'deploy', idempotency_key: 'k' },
      { type: 'note_made', extra: 1 },
      'not an object',
      { type: 'checkin', payload: { playbook_version: '9.9' } },
      { type: 'report' },
      { type: 'big', payload: { text: 'x'.repeat(PAYLOAD_MAX_BYTES) } },
      { type: 'nul', payload: { text: 'a\u0000b' } },
      { type: 'half', payload: { text: 'a\ud83d' } },
      { type: 'refund_request', idempotency_key: 'rr-1', state: 'intended' },
      { type: 'sitting_done', state: 'intended', payload: { cards: 15 } },
    ],
  });
  assert.deepEqual(r.events.map((e) => [e.index, e.type, e.result]), [
    [0, 'reply_seen', 'stored'],
    [1, '', 'rejected'],
    [2, 'deploy', 'rejected'],
    [3, 'deploy', 'rejected'],
    [4, 'note_made', 'rejected'],
    [5, '', 'rejected'],
    [6, 'checkin', 'rejected'],
    [7, 'report', 'rejected'],
    [8, 'big', 'rejected'],
    [9, 'nul', 'rejected'],
    [10, 'half', 'rejected'],
    [11, 'refund_request', 'rejected'],
    [12, 'sitting_done', 'stored'],
  ]);
  assert.match(r.events[2].reason!, /needs idempotency_key and state/);
  assert.match(r.events[6].reason!, /brain's own event type/);
  assert.match(r.events[8].reason!, /over 8000 bytes/);
  for (const e of r.events) if (e.result === 'rejected') assert.ok(e.reason && e.reason.length > 0 && !e.reason.includes('—'), JSON.stringify(e));
  const rows = await eventsOf(p);
  assert.deepEqual(rows.map((e) => [e.type, e.state, e.source, e.channel]), [
    ['reply_seen', 'done', 'untrusted', null],
    ['sitting_done', 'done', 'trusted', null],
  ]);
  assert.ok(rows.every((e) => String(e.run_id) === r.run_id));
  // Only one checkin-typed row could exist: none here, since no checkin ran.
  const [own] = await sql()`SELECT count(*)::int AS c FROM brain_events WHERE project_id = ${p.id} AND type = 'checkin'`;
  assert.equal(own.c, 0);
});

test('readEvent and unstorable are pure checks', () => {
  assert.equal(unstorable({ a: ['ok', { b: 'fine 😀' }] }), false);
  assert.equal(unstorable({ a: ['ok', { b: 'x\u0000' }] }), true);
  assert.equal(unstorable({ 'k\udc00': 1 }), true);
  let deep: unknown = 'leaf';
  for (let i = 0; i < 20; i++) deep = { d: deep };
  const r = readEvent({ type: 'deep_one', payload: deep });
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /nested too deep/);
  const dm = readEvent({ type: 'send_dm', idempotency_key: 'k', state: 'intended', channel: 'email' });
  assert.ok(dm.ok && dm.event.type === 'send' && dm.event.channel === 'email');
  const id = readEvent({ type: 'post', basis: 42 });
  assert.ok(id.ok && id.event.basis === '42');
  for (const bad of [{ type: 'a' }, { type: 'x'.repeat(41) }, { type: '9lives' }, { type: 'ok_type', state: 'sent' }, { type: 'ok_type', source: 'web' }, { type: 'ok_type', basis: -1 }, { type: 'ok_type', payload: [] }, null, 7])
    assert.equal(readEvent(bad).ok, false, JSON.stringify(bad));
});

test('a closed run reported again writes nothing', { skip }, async () => {
  const p = await seed('validate');
  const yes = await standing(p);
  const c = await check(p, 'chief');
  const first = await ok(p, { run_id: c.run_id, events: [{ type: 'handoff_made' }, { type: 'Bad' }, deploy(yes, 'x-1', 'intended')], cost: { tokens: 5 } }, at(HOUR));
  const before = await counts(p);
  const rows = await eventsOf(p);
  const again = await ok(p, { run_id: c.run_id, outcome: 'failed', note: 'retry', events: [{ type: 'handoff_made' }, deploy(yes, 'x-2', 'intended')], cost: { tokens: 99 } }, at(2 * HOUR));
  assert.equal(again.already_reported, true);
  assert.equal(again.run_id, c.run_id);
  assert.equal(again.outcome, 'done');
  assert.equal(again.next_due, first.next_due);
  assert.deepEqual(again.events, [
    { index: 0, type: 'handoff_made', result: 'stored', duplicate: false, event_id: String(rows[0].id) },
    { index: 1, type: 'deploy', result: 'stored', duplicate: false, event_id: String(rows[1].id) },
  ]);
  assert.deepEqual(await counts(p), before);
  const [run] = await runsOf(p);
  assert.equal(run.outcome, 'done');
  assert.deepEqual(run.cost, { tokens: 5 });
  assert.equal(run.finished_at?.toISOString(), at(HOUR).toISOString());
});

test("a run_id of another project or role is refused", { skip }, async () => {
  const p = await seed('validate');
  const c = await check(p, 'chief');
  const mineToo = await seed('validate', { builderId: p.builderId });
  const theirs = await seed('validate');
  const t = await check(theirs, 'chief');
  const before = await counts(p);
  for (const [who, args] of [
    [p, { run_id: t.run_id }],
    [mineToo, { run_id: c.run_id }],
    [p, { run_id: c.run_id, role: 'growth' }],
    [p, { run_id: '999999999999' }],
    [p, { run_id: c.run_id, step_id: 'some-other-step' }],
  ] as [Seeded, Record<string, unknown>][]) {
    const r = await refused(who, { ...args, events: [{ type: 'should_not_store' }] });
    assert.equal(r.reason, 'no_run', JSON.stringify(args));
    assert.equal(r.show_to_builder, 'I could not find that run.');
    assert.match(r.agent_note, /Nothing was written/);
  }
  assert.deepEqual(await counts(p), before);
  assert.equal((await counts(mineToo)).events, 0);
  assert.equal((await runsOf(p))[0].status, 'running');
  assert.equal((await runsOf(theirs))[0].status, 'running');
  // Another founder's project reads as not found, as in checkin.
  const r = await report({ builderId: theirs.builderId, installationId: 1, now: NOW }, { role: 'chief', outcome: 'done', project: p.slug });
  assert.equal((r as ReportRefusal).reason, 'not_found');
  assert.match((r as ReportRefusal).agent_note, /Call report with no project/);
  // A number is read as the id.
  assert.equal((await ok(p, { run_id: Number(c.run_id) })).run_id, c.run_id);
});

test('report refuses a caller with no founder, no project or unreadable input, and writes nothing', { skip }, async () => {
  const anon = await report({ builderId: null, installationId: 1, now: NOW }, { role: 'chief', outcome: 'done' });
  assert.equal((anon as ReportRefusal).reason, 'sign_in');
  const lone = await founder();
  const none = await report({ builderId: lone, installationId: 1, now: NOW }, { role: 'chief', outcome: 'done' });
  assert.equal((none as ReportRefusal).reason, 'no_project');
  const p = await seed('validate');
  for (const args of [{ outcome: 'ok' }, { outcome: undefined }, { role: 'ceo' }, { note: 'x'.repeat(1001) }, { note: 'a\u0000' }, { run_id: 'abc' }, { run_id: 0 }, { events: {} }, { extra: 1 }]) {
    const r = await refused(p, args);
    assert.equal(r.reason, 'bad_input', JSON.stringify(args));
    assert.match(r.agent_note, /fix it and call again/);
  }
  assert.deepEqual(await counts(p), { runs: 0, events: 0 });
  // Role in any letter case, as in checkin.
  assert.equal((await ok(p, { role: ' Chief ' })).role, 'chief');
});

test('cost limits: a flat object of plain numbers and short strings, at most 2,000 bytes', { skip }, async () => {
  const p = await seed('validate');
  for (const cost of [
    { nested: { usd: 1 } },
    { list: [1, 2] },
    { flag: true },
    { nothing: null },
    { long: 'x'.repeat(201) },
    { nan: Number.NaN },
    { text: 'a\u0000' },
    Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, 'x'.repeat(100)])),
    [1],
    'free',
    7,
  ]) {
    const r = await refused(p, { cost });
    assert.equal(r.reason, 'bad_input', JSON.stringify(cost).slice(0, 60));
  }
  assert.deepEqual(await counts(p), { runs: 0, events: 0 });
  const fits = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'x'.repeat(200)]));
  assert.ok(Buffer.byteLength(JSON.stringify(fits)) <= COST_MAX_BYTES);
  await ok(p, { cost: fits });
  await ok(p, { cost: { grok_pct_before: 40.5, grok_pct_after: 41, claude_minutes: 12, method: 'CheckSubscriptionUsage' } });
  const runs = await runsOf(p);
  assert.deepEqual(runs[0].cost, fits);
  assert.deepEqual(runs[1].cost, { grok_pct_before: 40.5, grok_pct_after: 41, claude_minutes: 12, method: 'CheckSubscriptionUsage' });
});

test('a reported usage percent is what the usage rule in checkin reads', { skip }, async () => {
  const p = await seed('validate');
  await ok(p, { role: 'researcher', cost: { grok_pct_after: 80 } }, at(-HOUR));
  const cto = await check(p, 'cto');
  assert.equal(cto.nothing_due, true);
  assert.match(cto.reason!, /75 percent/);
  assert.equal((await check(p, 'chief')).nothing_due, false);
});

test('the 50 event cap', { skip }, async () => {
  const p = await seed('validate');
  const many = (k: number) => Array.from({ length: k }, (_, i) => ({ type: 'tick_seen', payload: { i } }));
  const over = await refused(p, { events: many(EVENTS_MAX + 1) });
  assert.equal(over.reason, 'bad_input');
  assert.deepEqual(await counts(p), { runs: 0, events: 0 });
  const r = await ok(p, { events: many(EVENTS_MAX) });
  assert.equal(r.events.length, 50);
  assert.ok(r.events.every((e, i) => e.index === i && e.result === 'stored'));
  assert.deepEqual((await eventsOf(p)).map((e) => e.payload.i), Array.from({ length: 50 }, (_, i) => i));
});

test('a routine report marks the routine done, and a once step reported done makes way for the next one', { skip }, async () => {
  // The routine: sell · Growth has repeating steps only.
  const s = await seed('sell');
  const routine = await check(s, 'growth');
  assert.equal(routine.step_id, ROUTINE);
  assert.ok(routine.step_ids && routine.step_ids.length > 0);
  await ok(s, { role: 'growth', run_id: routine.run_id, step_id: ROUTINE }, at(HOUR));
  const soon = await check(s, 'growth', at(19 * HOUR));
  assert.equal(soon.nothing_due, true);
  assert.equal(soon.run_id, null);
  const nextDay = await check(s, 'growth', at(22 * HOUR));
  assert.equal(nextDay.step_id, ROUTINE);
  assert.notEqual(nextDay.run_id, routine.run_id);

  // Once steps, in order.
  const p = await seed('validate');
  const once = stepsFor('validate', 'chief').filter((x) => x.cadence === 'once').map((x) => x.id);
  assert.ok(once.length >= 2);
  const first = await check(p, 'chief');
  assert.equal(first.step_id, once[0]);
  await ok(p, { run_id: first.run_id }, at(60_000));
  const second = await check(p, 'chief', at(120_000));
  assert.equal(second.step_id, once[1]);
  assert.equal(second.already_running, false);

  // Failed: served again at once. Blocked: it waits and is listed.
  const f = await seed('validate');
  const a = await check(f, 'chief');
  await ok(f, { run_id: a.run_id, outcome: 'failed' }, at(60_000));
  const b = await check(f, 'chief', at(120_000));
  assert.equal(b.step_id, once[0]);
  assert.notEqual(b.run_id, a.run_id);
  await ok(f, { run_id: b.run_id, outcome: 'blocked' }, at(180_000));
  const c = await check(f, 'chief', at(240_000));
  assert.deepEqual(c.blocked, [once[0]]);
  assert.notEqual(c.step_id, once[0]);
});

test('two concurrent intended reports with the same key give exactly one stored and one duplicate', { skip }, async () => {
  const p = await seed('build');
  const yes = await standing(p);
  const one = () => ok(p, { role: 'cto', events: [deploy(yes, 'race-1', 'intended')] });
  const [a, b] = await Promise.all([one(), one()]);
  assert.deepEqual([a.events[0].result, b.events[0].result].sort(), ['duplicate', 'stored']);
  assert.equal(a.events[0].event_id, b.events[0].event_id);
  assert.equal((await eventsOf(p)).length, 1);
  // And one run closed by two reports at once: one closes it, the other sees it closed or makes its own run.
  const q = await seed('validate');
  const c = await check(q, 'chief');
  const both = await Promise.all([ok(q, { run_id: c.run_id, events: [{ type: 'once_seen' }] }), ok(q, { run_id: c.run_id, events: [{ type: 'once_seen' }] })]);
  assert.deepEqual(both.map((r) => r.already_reported === true).sort(), [false, true]);
  assert.equal((await eventsOf(q)).length, 1);
});

test('A4 fix round S1: the intake Chief walks all its once-steps in one sitting by checkin, report, checkin; the validate CTO is served all four once-steps in turn', { skip }, async () => {
  for (const [stage, role] of [['intake', 'chief'], ['validate', 'cto']] as [Stage, Role][]) {
    const p = await seed(stage);
    const once = stepsFor(stage, role).filter((x) => x.cadence === 'once').map((x) => x.id);
    assert.equal(stepsFor(stage, role).length, once.length, `${stage} ${role} has once steps only`);
    if (role === 'cto') assert.deepEqual(once, ['validate-cto-payment-link', 'validate-cto-test-payment', 'validate-cto-terms-page', 'validate-cto-report']);
    else assert.ok(once.length >= 5);
    const served: string[] = [];
    // One sitting: every call at the same minute, each checkin made only because the last answer said more waits.
    let more = true;
    for (let i = 0; more && i < 30; i++) {
      const now = at(i * 1000);
      const c = await check(p, role, now);
      assert.equal(c.nothing_due, false, `${stage} ${role} ${i}`);
      served.push(c.step_id!);
      const last = served.length === once.length;
      // The checkin itself says whether more waits behind this step, so the bot is never sent away early.
      assert.deepEqual([c.more_now === true, c.next_due === now.toISOString()], [!last, !last], c.step_id!);
      const r = await ok(p, { role, run_id: c.run_id }, now);
      assert.equal(r.more_now === true, !last, c.step_id!);
      if (!last) assert.deepEqual([r.next_due, r.agent_note], [now.toISOString(), 'More is waiting. Check in again now.']);
      more = r.more_now === true;
    }
    assert.deepEqual(served, once, `${stage} ${role}`);
    // After the last one the cadence rule applies: the Chief daily, the CTO when the Chief hands it work.
    const end = at(60_000);
    const after_ = await check(p, role, end);
    assert.equal(after_.nothing_due, true);
    if (role === 'chief') assert.equal(after_.next_due, new Date(end.getTime() + DAY).toISOString());
    else assert.deepEqual([after_.next_due, after_.next_due_reason], [null, 'this role runs when the Chief hands it work']);
  }
  // After the last once step a due routine is "more" too: build CTO has three once steps, then its daily steps.
  const b = await seed('build');
  let c = await check(b, 'cto');
  for (let i = 0; i < 3; i++) {
    assert.notEqual(c.step_id, ROUTINE);
    assert.equal(c.more_now, true);
    assert.equal((await ok(b, { role: 'cto', run_id: c.run_id })).more_now, true);
    c = await check(b, 'cto');
  }
  assert.equal(c.step_id, ROUTINE);
  assert.equal('more_now' in c, false);
  const done = await ok(b, { role: 'cto', run_id: c.run_id });
  assert.deepEqual([done.next_due, 'more_now' in done], [at(DAY).toISOString(), false]);
  // A blocked once step: the routine behind it is what waits.
  const v = await seed('validate');
  const g = await check(v, 'growth');
  const blocked = await ok(v, { role: 'growth', run_id: g.run_id, outcome: 'blocked' });
  assert.equal(blocked.more_now, true);
  assert.equal((await check(v, 'growth')).step_id, ROUTINE);
  // A stage change in the report: what waits is the role's first step in the new stage.
  const i = await seed('intake');
  const moved = await ok(i, { events: [{ type: 'founder_yes', payload: { gate: 'intake>validate', quote: 'yes, go' } }, { type: 'stage_change', payload: { to: 'validate' } }] });
  assert.deepEqual([moved.project.stage, moved.more_now, moved.next_due], ['validate', true, NOW.toISOString()]);
  assert.equal((await check(i, 'chief')).step_id, 'validate-chief-handoff');
});

test('A4 fix round S3: a late report closes the sibling run of the same step, and the next checkin serves the next step', { skip }, async () => {
  const p = await seed('validate');
  const t = (h: number, m: number): Date => new Date(Date.UTC(2026, 11, 9, h, m));
  const once = stepsFor('validate', 'chief').filter((x) => x.cadence === 'once').map((x) => x.id);
  const first = await check(p, 'chief', t(9, 0));
  // The hold ran out at 11:00: a second run is opened for the same step.
  const second = await check(p, 'chief', t(11, 5));
  assert.deepEqual([second.step_id, second.already_running, second.run_id !== first.run_id], [once[0], false, true]);
  // The first bot reports late.
  const r = await ok(p, { run_id: first.run_id }, t(11, 10));
  assert.equal(r.more_now, true);
  const runs = await runsOf(p);
  assert.deepEqual(runs.map((x) => [x.status, x.outcome]), [['done', 'done'], ['failed', 'superseded']]);
  assert.equal(runs[1].finished_at?.toISOString(), t(11, 10).toISOString());
  // The next checkin is served the next step, not the finished one held by the second run.
  const next = await check(p, 'chief', t(11, 15));
  assert.deepEqual([next.step_id, next.already_running, next.blocked], [once[1], false, []]);
  // The second bot reports its run after all: nothing is written, and the answer says how the run ended.
  const before = await counts(p);
  const late = await ok(p, { run_id: second.run_id }, t(11, 20));
  assert.deepEqual([late.already_reported, late.outcome], [true, 'superseded']);
  assert.deepEqual(await counts(p), before);
  // Another role's run of its own step, and another project's, are not touched.
  const g = await check(p, 'growth', t(11, 16));
  await ok(p, { run_id: next.run_id }, t(11, 17));
  assert.equal((await runsOf(p)).find((x) => x.id === g.run_id)!.status, 'running');

  // A failed report closes the sibling too; superseded is not blocked, so the step is served again and not listed.
  const f = await seed('validate');
  const a = await check(f, 'chief', t(9, 0));
  const b = await check(f, 'chief', t(11, 5));
  await ok(f, { run_id: a.run_id, outcome: 'failed' }, t(11, 10));
  assert.deepEqual((await runsOf(f)).map((x) => x.outcome), ['failed', 'superseded']);
  assert.notEqual(b.run_id, a.run_id);
  const again = await check(f, 'chief', t(11, 15));
  assert.deepEqual([again.step_id, again.already_running, again.blocked], [once[0], false, []]);
  // A blocked report with a sibling: the step waits, though the newest run of it is the superseded one.
  const k = await seed('validate');
  const k1 = await check(k, 'chief', t(9, 0));
  await check(k, 'chief', t(11, 5));
  await ok(k, { run_id: k1.run_id, outcome: 'blocked' }, t(11, 10));
  const waits = await check(k, 'chief', t(11, 15));
  assert.deepEqual([waits.blocked, waits.step_id], [[once[0]], ROUTINE]);
  // Two routine runs: the report of one closes the other, and the routine is done.
  const s = await seed('sell');
  const r1 = await check(s, 'growth', t(9, 0));
  const r2 = await check(s, 'growth', t(11, 5));
  assert.notEqual(r1.run_id, r2.run_id);
  await ok(s, { role: 'growth', run_id: r1.run_id }, t(11, 10));
  assert.deepEqual((await runsOf(s)).map((x) => x.outcome), ['done', 'superseded']);
  assert.equal((await check(s, 'growth', t(11, 15))).nothing_due, true);
});

test('A4 fix round S4: a routine reported blocked is not done, and its weekly steps are not marked done', { skip }, async () => {
  const p = await seed('sell');
  const first = await check(p, 'cfo');
  assert.deepEqual(first.step_ids, ['sell-cfo-payments', 'sell-cfo-books']);
  const r = await ok(p, { role: 'cfo', run_id: first.run_id, outcome: 'blocked' }, at(HOUR));
  // The same routine again is what waits; a blocked run is not a failed one, so the bot is told to come back.
  assert.equal(r.more_now, true);
  const again = await check(p, 'cfo', at(2 * HOUR));
  assert.deepEqual([again.step_id, again.step_ids], [ROUTINE, ['sell-cfo-payments', 'sell-cfo-books']]);
  assert.notEqual(again.run_id, first.run_id);
  // Whatever its status: a row stored as done with outcome blocked reads the same.
  const q = await seed('sell');
  const c = await check(q, 'cfo');
  await sql()`UPDATE brain_runs SET status = 'done', outcome = 'blocked', finished_at = ${at(HOUR)} WHERE id = ${c.run_id}`;
  assert.deepEqual((await check(q, 'cfo', at(2 * HOUR))).step_ids, ['sell-cfo-payments', 'sell-cfo-books']);
  // Done for real: the weekly step is done for 6.5 days.
  await ok(p, { role: 'cfo', run_id: again.run_id }, at(3 * HOUR));
  assert.deepEqual((await check(p, 'cfo', at(2 * DAY))).step_ids, ['sell-cfo-payments']);
});

test('A4 fix round N3: a usage percent in cost is a number from 0 to 100', { skip }, async () => {
  const p = await seed('validate');
  for (const cost of [{ grok_pct_after: '80%' }, { grok_pct_after: '80' }, { grok_pct_before: 'half' }, { grok_pct_after: 101 }, { grok_pct_before: -1 }, { grok_pct_before: 40, grok_pct_after: 1000 }]) {
    const r = await refused(p, { cost });
    assert.deepEqual([r.reason, r.show_to_builder], ['bad_input', PERCENT_LINE], JSON.stringify(cost));
    assert.match(r.agent_note, /cost\.grok_pct_(before|after): a number from 0 to 100, like 80/);
  }
  assert.equal(PERCENT_LINE, 'Send the usage percent as a number from 0 to 100.');
  assert.deepEqual(await counts(p), { runs: 0, events: 0 });
  for (const cost of [{ grok_pct_after: 0 }, { grok_pct_before: 99.5, grok_pct_after: 100 }, { usd: 3 }]) await ok(p, { cost });
  assert.equal((await runsOf(p)).length, 3);
});

test('A4 fix round S5: a blank project reads as absent in report', { skip }, async () => {
  const p = await seed('validate');
  for (const project of ['', '   ', '\n\t', null]) {
    const r = await report({ builderId: p.builderId, installationId: 1, now: NOW }, { role: 'chief', outcome: 'done', project });
    assert.equal(isRefused(r), false, JSON.stringify(project));
    assert.equal((r as ReportReply).project.slug, p.slug);
  }
});
