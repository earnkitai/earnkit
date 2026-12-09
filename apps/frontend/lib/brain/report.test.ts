/**
 * Brain v1 A5: `report`. The run is closed with its outcome, cost and next_due; events are stored in order, each
 * with its own result; a side effect goes `intended` then `done` under one key; and a retry writes nothing twice.
 * The checkins here are the real `checkin`.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { HOLD_MS, MORE_NOW_LINE, ROUTINE, checkin, type CheckinReply } from './checkin';
import { stepsFor, type Role, type Stage } from './playbook';
import { newPaymentTag } from './projects';
import { COST_NEEDS_OUTCOME_LINE, NOTHING_TO_REPORT_LINE, PROGRESS_REASON, PERCENT_LINE, ALREADY_RECORDED, COST_MAX_BYTES, EVENTS_MAX, INTENDED_FIRST, PAYLOAD_MAX_BYTES, STEP_ID, readEvent, report, unstorable, type ReportRefusal, type ReportReply } from './report';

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
    INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at) VALUES (${builderId}, ${slug}, ${newPaymentTag()}, ${stage}, ${at(-10 * DAY)}) RETURNING id`;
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
type Ev = { id: string; run_id: string | null; type: string; idempotency_key: string | null; state: string; source: string; channel: string | null; payload: Record<string, unknown>; created_at: Date };
/** The project's events, without the brain's own `checkin` and `report` rows and the seeded `founder_yes`. */
const eventsOf = (p: Seeded) =>
  sql()<Ev[]>`SELECT id, run_id, type, idempotency_key, state, source, channel, payload, created_at FROM brain_events
              WHERE project_id = ${p.id} AND type NOT IN ('checkin', 'report', 'founder_yes') ORDER BY id`;
type RunRow = { id: string; role: string; step_id: string | null; status: string; outcome: string | null; next_due: Date | null; finished_at: Date | null; cost: Record<string, unknown> | null; playbook_version: string | null };
// B3: a Chief checkin on these long-entered projects writes marker rows for the roles that never ran (status
// overdue, no step; checkin.test.ts). They are not runs of a step, so the helpers below leave them out.
const MARKER = sql()`(status = 'overdue' AND step_id IS NULL)`;
const runsOf = (p: Seeded) =>
  sql()<RunRow[]>`SELECT id, role, step_id, status, outcome, next_due, finished_at, cost, playbook_version FROM brain_runs WHERE project_id = ${p.id} AND NOT ${MARKER} ORDER BY id`;
const counts = async (p: Seeded) => {
  const [r] = await sql()`SELECT (SELECT count(*)::int FROM brain_runs WHERE project_id = ${p.id} AND NOT ${MARKER}) AS runs, (SELECT count(*)::int FROM brain_events WHERE project_id = ${p.id}) AS events`;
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
  const weekly = await ok(s, { role: 'cto', run_id: cto.run_id, outcome: 'failed' });
  assert.equal(weekly.run_id, cto.run_id);
  // v1.1 G: a failed routine waits 1 hour.
  assert.equal(weekly.next_due, at(HOUR).toISOString());
  assert.equal('more_now' in weekly, false);
  // A weekly-only role (the CTO in deliver) is due in 7 days.
  const dl = await seed('deliver');
  const dlRun = await check(dl, 'cto');
  assert.equal((await ok(dl, { role: 'cto', run_id: dlRun.run_id })).next_due, at(7 * DAY).toISOString());
  assert.equal((await runsOf(s))[0].status, 'failed');
  const d = await seed('discover');
  const none = await ok(d, { role: 'cto' });
  assert.equal(none.next_due, null);
  assert.equal(typeof none.next_due_reason, 'string');
});

// A5 fix round (B1, S5): this test was 'a report with no run_id closes the running run, and with none open makes
// its own run'. The rule changed: a report closes a run only when it names run_id or step_id, because a report that
// closed whatever run was open let an approval logged between checkin and report finish a step nobody did.
test('a report with no run_id and no step_id is outside a step: it opens no run and closes none', { skip }, async () => {
  const p = await seed('validate');
  const c = await check(p, 'chief');
  const adhoc = await ok(p, { note: 'the founder checked the terms', outcome: 'blocked', cost: { usd: 0.01 }, events: [{ type: 'legal_note', payload: { note: 'checked' } }] }, at(60_000));
  assert.equal(adhoc.run_id, null);
  assert.equal(adhoc.outcome, 'blocked');
  assert.equal(adhoc.already_reported, undefined);
  // The run checkin opened is still running, and no run was made.
  const runs = await runsOf(p);
  assert.deepEqual(runs.map((r) => [r.id, r.status, r.outcome, r.cost]), [[c.run_id, 'running', null, null]]);
  // The event and the report's own event carry no run; the outcome, note and cost are in the report event.
  const [e] = await eventsOf(p);
  assert.equal(e.run_id, null);
  assert.equal(e.state, 'done');
  assert.equal(e.source, 'trusted');
  assert.equal(e.created_at.toISOString(), at(60_000).toISOString());
  assert.deepEqual(adhoc.events, [{ index: 0, type: 'legal_note', result: 'stored', duplicate: false, event_id: String(e.id) }]);
  const [own] = await sql()`SELECT run_id, payload FROM brain_events WHERE project_id = ${p.id} AND type = 'report'`;
  assert.equal(own.run_id, null);
  assert.deepEqual(own.payload, { role: 'chief', step_id: null, outcome: 'blocked', note: 'the founder checked the terms', cost: { usd: 0.01 } });
  // The held step is still the Chief's: the next checkin returns the same run.
  const held = await check(p, 'chief', at(120_000));
  assert.deepEqual([held.run_id, held.already_running], [c.run_id, true]);
  // Naming the run closes it.
  assert.equal((await ok(p, { run_id: c.run_id }, at(180_000))).run_id, c.run_id);
  assert.equal((await runsOf(p))[0].status, 'done');

  // A step_id picks the open run of that step; with no such run nothing is written.
  const g = await check(p, 'growth');
  const before = await counts(p);
  const miss = await refused(p, { role: 'growth', step_id: 'validate-growth-nope' });
  assert.equal(miss.reason, 'no_run');
  assert.match(miss.agent_note, /A report with no run_id and no step_id is outside a step: it closes no run\./);
  assert.deepEqual(await counts(p), before);
  assert.equal((await ok(p, { role: 'growth', step_id: g.step_id })).run_id, g.run_id);
  // With no open run of that step, the newest closed one: nothing about the run changes.
  const late = await ok(p, { role: 'growth', step_id: g.step_id, outcome: 'failed' }, at(HOUR));
  assert.deepEqual([late.run_id, late.already_reported, late.outcome], [g.run_id, true, 'done']);
  // A run of an earlier stage entry is not picked up by its step.
  const q = await seed('validate');
  const old = await check(q, 'chief');
  await sql()`UPDATE brain_projects SET stage_entered_at = ${at(HOUR)} WHERE id = ${q.id}`;
  assert.equal((await refused(q, { step_id: old.step_id }, at(2 * HOUR))).reason, 'no_run');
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
  // S3: the stored payload names the yes that allowed it.
  assert.deepEqual(rows[0].payload, { target: 'railway', basis: yes });
  assert.equal(rows[0].state, 'intended');
  // Only the second report's own report event was added (a report outside a step makes no run).
  assert.deepEqual(await counts(p), { runs: before.runs, events: before.events + 1 });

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
  // One rejected event undoes nothing else: the report itself is recorded.
  assert.equal((await sql()`SELECT 1 FROM brain_events WHERE project_id = ${p.id} AND type = 'report'`).length, 1);
});

test('intended then done updates one row; done twice is a duplicate; a different type on the same key is rejected', { skip }, async () => {
  const p = await seed('build');
  const yes = await standing(p);
  const a = await ok(p, { role: 'cto', events: [deploy(yes, 'd-1', 'intended', { payload: { target: 'railway' }, channel: 'other' })] });
  const done = await ok(p, { role: 'cto', events: [deploy(yes, 'd-1', 'done', { payload: { url: 'https://app.example', log: 'x'.repeat(600) } })] }, at(HOUR));
  assert.deepEqual(done.events, [{ index: 0, type: 'deploy', result: 'stored', duplicate: false, event_id: a.events[0].event_id }]);
  let rows = await eventsOf(p);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, 'done');
  // N2: what came with `done` is kept under result, cut like any reported text; S3: the basis is in the payload.
  const kept = { target: 'railway', basis: yes, done_at: at(HOUR).toISOString(), result: { url: 'https://app.example', log: 'x'.repeat(500), truncated: true } };
  assert.deepEqual(rows[0].payload, kept);
  assert.equal(rows[0].run_id, null);
  assert.equal(a.run_id, null);
  assert.equal(rows[0].channel, 'other');

  const twice = await ok(p, { role: 'cto', events: [deploy(yes, 'd-1', 'done'), deploy(yes, 'd-1', 'failed'), deploy(yes, 'd-1', 'intended')] }, at(2 * HOUR));
  assert.deepEqual(twice.events.map((e) => [e.result, e.duplicate, e.reason]), [
    ['duplicate', true, ALREADY_RECORDED],
    ['rejected', undefined, 'already recorded as done'],
    ['duplicate', true, ALREADY_RECORDED],
  ]);
  rows = await eventsOf(p);
  assert.deepEqual(rows[0].payload, kept);

  // failed is stamped the same way.
  await ok(p, { role: 'cto', events: [deploy(yes, 'd-2', 'intended')] });
  await ok(p, { role: 'cto', events: [deploy(yes, 'd-2', 'failed')] }, at(HOUR));
  rows = await eventsOf(p);
  assert.equal(rows[1].state, 'failed');
  assert.deepEqual(rows[1].payload, { basis: yes, failed_at: at(HOUR).toISOString() });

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
  assert.ok(rows.every((e) => e.run_id === null) && r.run_id === null);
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

// A5 fix round (B1): this test was 'a closed run reported again writes nothing', and it pinned a bug: every event
// of a second report for a closed run was dropped, so `intended` with run_id 47 then `done` with run_id 47 left the
// send `intended` for ever. The rule now: the run is closed once and never changed again, but the events are read
// as always. A repeat of the identical report stores nothing new for the run or for keyed events.
test('a closed run reported again: the run is not changed, keyed events are recorded once, and done after intended lands', { skip }, async () => {
  const p = await seed('validate');
  const yes = await standing(p);
  const c = await check(p, 'chief');
  const report1 = { run_id: c.run_id, events: [{ type: 'handoff_made', idempotency_key: 'handoff-1' }, { type: 'Bad' }, deploy(yes, 'x-1', 'intended')], cost: { tokens: 5 } };
  const first = await ok(p, report1, at(HOUR));
  const before = await counts(p);
  const rows = await eventsOf(p);
  // The identical report again: nothing new.
  const again = await ok(p, { ...report1, outcome: 'failed', note: 'retry', cost: { tokens: 99 } }, at(2 * HOUR));
  assert.equal(again.already_reported, true);
  assert.equal(again.run_id, c.run_id);
  assert.equal(again.outcome, 'done');
  assert.equal(again.next_due, first.next_due);
  assert.deepEqual(again.events, [
    { index: 0, type: 'handoff_made', result: 'duplicate', duplicate: true, event_id: String(rows[0].id), reason: ALREADY_RECORDED },
    { index: 1, type: '', result: 'rejected', reason: again.events[1].reason },
    { index: 2, type: 'deploy', result: 'duplicate', duplicate: true, event_id: String(rows[1].id), reason: ALREADY_RECORDED },
  ]);
  assert.deepEqual(await counts(p), before);
  let [run] = await runsOf(p);
  assert.equal(run.outcome, 'done');
  assert.deepEqual(run.cost, { tokens: 5 });
  assert.equal(run.finished_at?.toISOString(), at(HOUR).toISOString());
  // The same run named again with what happened next: done lands on the intended row, and a new keyed event is stored.
  const next = await ok(p, { run_id: c.run_id, events: [deploy(yes, 'x-1', 'done'), deploy(yes, 'x-2', 'intended')] }, at(3 * HOUR));
  assert.equal(next.already_reported, true);
  assert.deepEqual(next.events.map((e) => [e.result, e.duplicate]), [['stored', false], ['stored', false]]);
  const after = await eventsOf(p);
  assert.deepEqual(after.map((e) => [e.type, e.state, String(e.run_id)]), [['handoff_made', 'done', c.run_id], ['deploy', 'done', c.run_id], ['deploy', 'intended', c.run_id]]);
  [run] = await runsOf(p);
  assert.deepEqual([run.status, run.outcome, run.finished_at?.toISOString()], ['done', 'done', at(HOUR).toISOString()]);
  assert.deepEqual(await counts(p), { runs: before.runs, events: before.events + 1 });
});

test('B1: a send reported intended with a run_id, then done with the same run_id, ends done with first_send_at set', { skip }, async () => {
  const p = await seed('validate');
  await ok(p, { events: [{ type: 'legal_review_logged' }, { type: 'template_approved', payload: { template: 'dm', version: 1 } }, { type: 'list_mark', payload: { recipient: 'ada', mark: 'go' } }] }, at(-HOUR));
  const c = await check(p, 'growth');
  const dm = (state: string) => ({ type: 'send', idempotency_key: 'card-1', state, channel: 'x_dm', payload: state === 'intended' ? { recipient: 'ada', template: 'dm', version: 1 } : { message_id: 'm-77' } });
  const intended = await ok(p, { role: 'growth', run_id: c.run_id, events: [dm('intended')] }, at(60_000));
  assert.deepEqual([intended.already_reported, intended.events[0].result], [undefined, 'stored']);
  const done = await ok(p, { role: 'growth', run_id: c.run_id, events: [dm('done')] }, at(120_000));
  assert.deepEqual([done.already_reported, done.events[0].result, done.events[0].event_id], [true, 'stored', intended.events[0].event_id]);
  const [row] = (await eventsOf(p)).filter((e) => e.type === 'send');
  assert.equal(row.state, 'done');
  assert.deepEqual(row.payload.result, { message_id: 'm-77' });
  const [project] = await sql()`SELECT first_send_at FROM brain_projects WHERE id = ${p.id}`;
  assert.equal(project.first_send_at?.toISOString(), at(120_000).toISOString());
});

test('S4: a report_key makes the whole report repeat-safe, unkeyed plain events included', { skip }, async () => {
  const p = await seed('validate');
  const c = await check(p, 'chief');
  const args = { run_id: c.run_id, report_key: 'chief-run-1', note: 'done', events: [{ type: 'cards_made', payload: { count: 3 } }, { type: 'brief_sent' }] };
  const first = await ok(p, args, at(HOUR));
  assert.equal(first.already_reported, undefined);
  const before = await counts(p);
  const again = await ok(p, args, at(2 * HOUR));
  assert.deepEqual(again, { ...first, already_reported: true });
  assert.deepEqual(await counts(p), before);
  assert.deepEqual((await eventsOf(p)).map((e) => e.type), ['cards_made', 'brief_sent']);
  const [own] = await sql()`SELECT idempotency_key, payload FROM brain_events WHERE project_id = ${p.id} AND type = 'report'`;
  assert.equal(own.idempotency_key, 'chief-run-1');
  assert.deepEqual(own.payload.reply, JSON.parse(JSON.stringify(first)));
  // Outside a step, and for a run already closed: the same.
  const out = { report_key: 'adhoc-1', events: [{ type: 'note_made' }] };
  const o1 = await ok(p, out, at(3 * HOUR));
  assert.deepEqual(await ok(p, out, at(4 * HOUR)), { ...o1, already_reported: true });
  const closed = { run_id: c.run_id, report_key: 'chief-run-1-late', events: [{ type: 'late_note' }] };
  const c1 = await ok(p, closed, at(5 * HOUR));
  assert.equal(c1.already_reported, true);
  assert.deepEqual(await ok(p, closed, at(6 * HOUR)), c1);
  assert.deepEqual((await eventsOf(p)).map((e) => e.type), ['cards_made', 'brief_sent', 'note_made', 'late_note']);
  // Without a key, unkeyed plain events of a repeat are stored again: that is what the key is for.
  await ok(p, { run_id: c.run_id, events: [{ type: 'late_note' }] }, at(7 * HOUR));
  assert.equal((await eventsOf(p)).filter((e) => e.type === 'late_note').length, 2);
  // The key shares the events' key space: an event cannot take a report's key, nor a report an event's.
  const clash = await ok(p, { events: [{ type: 'qa_result', idempotency_key: 'adhoc-1' }, { type: 'qa_result', idempotency_key: 'qa-9' }] }, at(8 * HOUR));
  assert.deepEqual(clash.events.map((e) => e.result), ['rejected', 'stored']);
  assert.match(clash.events[0].reason!, /already used by a report event/);
  const n = await counts(p);
  assert.equal((await refused(p, { report_key: 'qa-9' }, at(9 * HOUR))).reason, 'bad_input');
  for (const report_key of ['x'.repeat(201), 'a\u0000b', 7]) assert.equal((await refused(p, { report_key })).reason, 'bad_input', JSON.stringify(report_key));
  assert.deepEqual(await counts(p), n);
  // Another project may use the same key.
  const q = await seed('validate');
  assert.equal((await ok(q, { report_key: 'chief-run-1' })).already_reported, undefined);
});

test('B2: step_id is a step id and nothing else; NUL or half a pair in any string of report or checkin never throws', { skip }, async () => {
  const p = await seed('validate');
  const before = await counts(p);
  for (const step_id of ['a\u0000', '\u0000', 'Validate-Chief', 'x'.repeat(81), ' routine', 'a b', "a'b", '-a', 'a\ud83d'])
    assert.equal((await refused(p, { step_id })).reason, 'bad_input', JSON.stringify(step_id));
  assert.deepEqual(await counts(p), before);
  assert.match('routine', STEP_ID);
  for (const stage of ['discover', 'intake', 'validate', 'build', 'sell', 'deliver'] as Stage[])
    for (const role of ['chief', 'researcher', 'cto', 'growth', 'cfo'] as Role[]) for (const step of stepsFor(stage, role)) assert.match(step.id, STEP_ID);
  // Every string field, with a NUL and with a lone surrogate, at the start, in the middle and alone.
  const bad = ['\u0000', 'a\u0000b', '\ud83d', 'a\udc00b'];
  const ctx = { builderId: p.builderId, installationId: 1, now: NOW };
  const event = { type: 'note_made', idempotency_key: 'k-1', state: 'done', source: 'trusted', channel: 'x_dm', basis: '1', payload: { text: 'hello' } };
  for (const junk of bad) {
    const reports: Record<string, unknown>[] = [
      ...['role', 'project', 'run_id', 'step_id', 'outcome', 'note', 'report_key'].map((k) => ({ role: 'chief', outcome: 'done', project: p.slug, [k]: junk })),
      { role: 'chief', outcome: 'done', project: p.slug, cost: { source: junk } },
      { role: 'chief', outcome: 'done', project: p.slug, cost: { [junk]: 1 } },
      ...Object.keys(event).filter((k) => k !== 'payload').map((k) => ({ role: 'chief', outcome: 'done', project: p.slug, events: [{ ...event, [k]: junk }] })),
      { role: 'chief', outcome: 'done', project: p.slug, events: [{ ...event, payload: { text: junk } }] },
      { role: 'chief', outcome: 'done', project: p.slug, events: [{ ...event, payload: { [junk]: 1 } }] },
      { role: 'chief', outcome: 'done', project: p.slug, events: [{ type: 'send', idempotency_key: 'k-2', state: 'intended', channel: 'x_dm', payload: { recipient: junk, template: junk, version: junk, kind: junk, intro_for: junk } }] },
      { role: 'chief', outcome: 'done', project: p.slug, events: [{ type: 'founder_yes', payload: { gate: junk, quote: junk } }, { type: 'list_mark', payload: { recipient: junk, mark: junk, mutual: junk } }, { type: 'stage_change', payload: { to: junk } }] },
    ];
    for (const args of reports) await assert.doesNotReject(report(ctx, args), JSON.stringify(args));
    for (const k of ['role', 'project', 'idea', 'name', 'reference_for'])
      await assert.doesNotReject(checkin(ctx, { role: 'chief', [k]: junk }), `checkin ${k} ${JSON.stringify(junk)}`);
    // A founder with no project yet: the idea and the name go to the insert.
    const fresh = { builderId: await founder(), installationId: 1, now: NOW };
    await assert.doesNotReject(checkin(fresh, { role: 'chief', idea: `An idea ${junk}`, name: `Name ${junk}` }));
    await assert.doesNotReject(checkin(fresh, { role: 'chief', idea: junk, name: junk }));
  }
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
  await ok(p, { run_id: (await check(p, 'chief')).run_id, cost: fits });
  await ok(p, { run_id: (await check(p, 'chief', at(60_000))).run_id, cost: { grok_pct_before: 40.5, grok_pct_after: 41, claude_minutes: 12, method: 'CheckSubscriptionUsage' } }, at(120_000));
  const runs = await runsOf(p);
  assert.deepEqual(runs[0].cost, fits);
  assert.deepEqual(runs[1].cost, { grok_pct_before: 40.5, grok_pct_after: 41, claude_minutes: 12, method: 'CheckSubscriptionUsage' });
});

test('a reported usage percent is what the usage rule in checkin reads', { skip }, async () => {
  const p = await seed('validate');
  const r = await check(p, 'researcher', at(-2 * HOUR));
  await ok(p, { role: 'researcher', run_id: r.run_id, cost: { grok_pct_after: 80 } }, at(-HOUR));
  const cto = await check(p, 'cto');
  assert.equal(cto.nothing_due, true);
  assert.match(cto.reason!, /75 percent/);
  assert.equal((await check(p, 'chief')).nothing_due, false);
  // A percent reported outside a step counts the same: it is the latest the brain was told.
  const q = await seed('validate');
  await ok(q, { role: 'researcher', cost: { grok_pct_after: 80 } }, at(-HOUR));
  assert.match((await check(q, 'cto')).reason!, /75 percent/);
  await ok(q, { role: 'researcher', cost: { grok_pct_after: 20 } }, at(-HOUR / 2));
  assert.equal((await check(q, 'cto')).nothing_due, false);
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

  // Failed: it waits 1 hour (v1.1 G), then is served again. Blocked: it waits and is listed.
  const f = await seed('validate');
  const a = await check(f, 'chief');
  await ok(f, { run_id: a.run_id, outcome: 'failed' }, at(60_000));
  const b = await check(f, 'chief', at(60_000 + HOUR));
  assert.equal(b.step_id, once[0]);
  assert.notEqual(b.run_id, a.run_id);
  await ok(f, { run_id: b.run_id, outcome: 'blocked' }, at(180_000 + HOUR));
  const c = await check(f, 'chief', at(240_000 + HOUR));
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
  // And one run closed by two reports at once: one closes it, the other sees it closed. With a report_key the
  // second writes nothing; a keyed event is stored once either way.
  const q = await seed('validate');
  const c = await check(q, 'chief');
  const twice = () => ok(q, { run_id: c.run_id, report_key: 'both-1', events: [{ type: 'once_seen' }, { type: 'keyed_seen', idempotency_key: 'seen-1' }] });
  const both = await Promise.all([twice(), twice()]);
  assert.deepEqual(both.map((r) => r.already_reported === true).sort(), [false, true]);
  assert.equal((await eventsOf(q)).length, 2);
});

test('A4 fix round S1: the intake Chief walks all its once-steps in one sitting by checkin, report, checkin; the validate CTO is served all four once-steps in turn', { skip }, async () => {
  for (const [stage, role] of [['intake', 'chief'], ['validate', 'cto']] as [Stage, Role][]) {
    const p = await seed(stage);
    // v1.1: the Chief reports the idea as narrow at the classify step, so the two branch steps are never served.
    const once = stepsFor(stage, role).filter((x) => x.cadence === 'once' && !x.only).map((x) => x.id);
    assert.equal(stepsFor(stage, role).filter((x) => !x.only).length, once.length, `${stage} ${role} has once steps only`);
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
      const r = await ok(p, { role, run_id: c.run_id, ...(c.step_id === 'intake-chief-classify' ? { events: [{ type: 'intake_classified', payload: { kind: 'narrow' } }] } : {}) }, now);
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
  // v1.1 I: the move waits for the CTO, Researcher and Growth intake steps.
  for (const [role, id] of [['cto', 'intake-cto-delivery-paragraph'], ['researcher', 'intake-researcher-demand'], ['growth', 'intake-growth-count']])
    await sql()`INSERT INTO brain_runs (project_id, role, step_id, status, outcome, started_at, finished_at, created_at) VALUES (${i.id}, ${role}, ${id}, 'done', 'done', ${NOW}, ${NOW}, ${NOW})`;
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
  // v1.1 G: after its 1 hour wait.
  const again = await check(f, 'chief', t(12, 15));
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
  // A7 fixes: this pinned `more_now: true` and the same routine served again an hour later, which looped a bot
  // until the hourly limit. A blocked routine waits 20 hours from its report, like a blocked once step.
  assert.equal('more_now' in r, false);
  // v1.1 D: the real time, 20 hours from the report.
  assert.equal(r.next_due, at(HOUR + 20 * HOUR).toISOString());
  const soon = await check(p, 'cfo', at(2 * HOUR));
  assert.deepEqual([soon.nothing_due, soon.run_id, soon.blocked, 'more_now' in soon], [true, null, [ROUTINE], false]);
  const again = await check(p, 'cfo', at(21 * HOUR));
  assert.deepEqual([again.step_id, again.step_ids, again.blocked], [ROUTINE, ['sell-cfo-payments', 'sell-cfo-books'], []]);
  assert.notEqual(again.run_id, first.run_id);
  // Whatever its status: a row stored as done with outcome blocked reads the same.
  const q = await seed('sell');
  const c = await check(q, 'cfo');
  await sql()`UPDATE brain_runs SET status = 'done', outcome = 'blocked', finished_at = ${at(HOUR)} WHERE id = ${c.run_id}`;
  assert.equal((await check(q, 'cfo', at(2 * HOUR))).nothing_due, true);
  assert.deepEqual((await check(q, 'cfo', at(21 * HOUR))).step_ids, ['sell-cfo-payments', 'sell-cfo-books']);
  // Done for real: the weekly step is done for 6.5 days.
  await ok(p, { role: 'cfo', run_id: again.run_id }, at(22 * HOUR));
  assert.deepEqual((await check(p, 'cfo', at(3 * DAY))).step_ids, ['sell-cfo-payments']);
});

test('A7 fixes: a blocked report never sends the bot round in a loop: checkin, report blocked, checkin opens no run', { skip }, async () => {
  // A role with a routine only (sell, Growth), and one with once steps and a routine (validate, Growth).
  for (const stage of ['sell', 'validate'] as Stage[]) {
    const p = await seed(stage);
    let t = 0;
    const opened: string[] = [];
    for (let i = 0; i < 6; i++) {
      const c = await check(p, 'growth', at((t += 60_000)));
      if (c.run_id === null) {
        assert.equal(c.nothing_due, true, stage);
        assert.equal('more_now' in c, false, stage);
        break;
      }
      opened.push(c.step_id!);
      const r = await ok(p, { role: 'growth', run_id: c.run_id, outcome: 'blocked' }, at((t += 60_000)));
      // Blocked never says "more now" for the thing just blocked: when more waits, it is another step.
      if (r.more_now) assert.notEqual((await check(p, 'growth', at(t + 1))).step_id, c.step_id, stage);
    }
    // Each thing was opened once: the blocked once step, then the routine, then nothing.
    assert.equal(new Set(opened).size, opened.length, `${stage}: ${opened.join(', ')}`);
    assert.ok(opened.length <= 2, `${stage}: ${opened.join(', ')}`);
    const runs = (await runsOf(p)).length;
    const last = await check(p, 'growth', at((t += 60_000)));
    assert.deepEqual([last.nothing_due, last.run_id], [true, null], stage);
    assert.ok(last.blocked.includes(ROUTINE), stage);
    assert.equal((await runsOf(p)).length, runs, stage);
  }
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
  assert.equal((await sql()`SELECT 1 FROM brain_events WHERE project_id = ${p.id} AND type = 'report'`).length, 3);
});

test('A4 fix round S5: a blank project reads as absent in report', { skip }, async () => {
  const p = await seed('validate');
  for (const project of ['', '   ', '\n\t', null]) {
    const r = await report({ builderId: p.builderId, installationId: 1, now: NOW }, { role: 'chief', outcome: 'done', project });
    assert.equal(isRefused(r), false, JSON.stringify(project));
    assert.equal((r as ReportReply).project.slug, p.slug);
  }
});

// ---- Phase B fix round: outcome is optional, and it is what closes a run ----

/** A progress report: no outcome. */
async function progress(p: Seeded, args: Record<string, unknown>, now: Date = NOW): Promise<ReportReply> {
  const r = await send(p, { role: 'growth', ...args }, now);
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
}
const approvals = [{ type: 'legal_review_logged' }, { type: 'template_approved', payload: { template: 'dm', version: 1 } }, { type: 'list_mark', payload: { recipient: 'ada', mark: 'go' } }];
const dm = (state: string, key = 'card-1') => ({ type: 'send', idempotency_key: key, state, channel: 'x_dm', payload: state === 'intended' ? { recipient: 'ada', template: 'dm', version: 1 } : { message_id: 'm-77' } });

test('the full loop: checkin, intended with run_id and no outcome, act, done with outcome and cost: the run ends done with its cost', { skip }, async () => {
  const p = await seed('validate');
  await ok(p, { events: approvals }, at(-HOUR));
  const c = await check(p, 'growth');
  // 1. intended, with the run and no outcome: stored, and the run is still open.
  const intended = await progress(p, { run_id: c.run_id, events: [dm('intended')] }, at(60_000));
  assert.deepEqual(intended, {
    project: { slug: p.slug, stage: 'validate' },
    role: 'growth',
    run_id: c.run_id,
    outcome: null,
    run_open: true,
    next_due: null,
    next_due_reason: PROGRESS_REASON,
    events: [{ index: 0, type: 'send', result: 'stored', duplicate: false, event_id: intended.events[0].event_id }],
  });
  let run = (await runsOf(p)).find((r) => r.id === c.run_id)!;
  assert.deepEqual([run.status, run.outcome, run.finished_at, run.cost, run.next_due], ['running', null, null, null, null]);
  // The step does not count as done from a progress report: the same step, the same run, held.
  const held = await check(p, 'growth', at(90_000));
  assert.deepEqual([held.step_id, held.run_id, held.already_running], [c.step_id, c.run_id, true]);
  // A progress report writes no report event of its own (no key, no note), and the event sits on the run.
  assert.equal((await sql()`SELECT 1 FROM brain_events WHERE project_id = ${p.id} AND type = 'report' AND run_id = ${c.run_id}`).length, 0);
  assert.equal(String((await eventsOf(p)).find((e) => e.type === 'send')!.run_id), c.run_id);
  // 2. done, with outcome and cost: the run is closed, and nothing is lost.
  const cost = { usd: 0.4, minutes: 6, source: 'grok', grok_pct_after: 90 };
  const done = await ok(p, { role: 'growth', run_id: c.run_id, note: 'sent the first card', cost, events: [dm('done')] }, at(120_000));
  assert.deepEqual([done.outcome, done.run_id, done.already_reported, 'run_open' in done], ['done', c.run_id, undefined, false]);
  assert.deepEqual(done.events, [{ index: 0, type: 'send', result: 'stored', duplicate: false, event_id: intended.events[0].event_id }]);
  run = (await runsOf(p)).find((r) => r.id === c.run_id)!;
  assert.deepEqual([run.status, run.outcome, run.finished_at?.toISOString()], ['done', 'done', at(120_000).toISOString()]);
  assert.deepEqual(run.cost, cost);
  const [row] = (await eventsOf(p)).filter((e) => e.type === 'send');
  assert.deepEqual([row.state, row.payload.result], ['done', { message_id: 'm-77' }]);
  const [project] = await sql()`SELECT first_send_at FROM brain_projects WHERE id = ${p.id}`;
  assert.equal(project.first_send_at?.toISOString(), at(120_000).toISOString());
  const [own] = await sql()`SELECT payload FROM brain_events WHERE project_id = ${p.id} AND type = 'report' AND run_id = ${c.run_id}`;
  assert.deepEqual(own.payload, { role: 'growth', step_id: c.step_id, outcome: 'done', note: 'sent the first card' });
  // The Chief sees the cost, and a non-essential role is stopped by the reported 90 percent.
  const chief = await check(p, 'chief', at(180_000));
  assert.deepEqual(chief.cost_this_week, { usd: 0.4, minutes: 6, grok_pct_after: 90, runs_without_cost: 0 });
  const cto = await check(p, 'cto', at(180_000));
  assert.equal(cto.nothing_due, true);
  assert.match(cto.reason!, /75 percent/);
  assert.equal((await check(p, 'growth', at(180_000))).nothing_due, false);
});

test('a bot that reports intended and then dies leaves the run running; after the 2 hour hold the step is served again and the same key answers duplicate', { skip }, async () => {
  const p = await seed('validate');
  await ok(p, { events: approvals }, at(-HOUR));
  const c = await check(p, 'growth');
  const intended = await progress(p, { run_id: c.run_id, events: [dm('intended')] }, at(60_000));
  assert.equal(intended.events[0].result, 'stored');
  // Inside the hold: the same run. The run is running, with no outcome and no cost.
  const inside = await check(p, 'growth', at(HOLD_MS - 1));
  assert.deepEqual([inside.run_id, inside.already_running], [c.run_id, true]);
  let runs = (await runsOf(p)).filter((r) => r.role === 'growth');
  assert.deepEqual(runs.map((r) => [r.id, r.status, r.outcome, r.cost]), [[c.run_id, 'running', null, null]]);
  // After it: the step is served again, in a new run.
  const again = await check(p, 'growth', at(HOLD_MS + 60_000));
  assert.deepEqual([again.step_id, again.already_running, again.nothing_due, again.run_id === c.run_id], [c.step_id, false, false, false]);
  // The new bot follows the same loop with the same key: duplicate, so it does not send a second time.
  const dup = await progress(p, { run_id: again.run_id, events: [dm('intended')] }, at(HOLD_MS + 120_000));
  assert.deepEqual(dup.events, [{ index: 0, type: 'send', result: 'duplicate', duplicate: true, event_id: intended.events[0].event_id, reason: ALREADY_RECORDED }]);
  assert.deepEqual([dup.outcome, dup.run_open], [null, true]);
  assert.equal((await eventsOf(p)).filter((e) => e.type === 'send').length, 1);
  runs = (await runsOf(p)).filter((r) => r.role === 'growth');
  assert.deepEqual(runs.map((r) => r.status), ['running', 'running']);
  const [project] = await sql()`SELECT first_send_at FROM brain_projects WHERE id = ${p.id}`;
  assert.equal(project.first_send_at, null);
});

test('a progress report closes nothing: it takes no cost, needs an event, attaches by step_id, and repeats safely under a report_key', { skip }, async () => {
  const p = await seed('validate');
  const c = await check(p, 'growth');
  const before = await counts(p);
  // No cost without an outcome, and no empty report: refused, and nothing is written.
  const noCost = (await send(p, { role: 'growth', run_id: c.run_id, events: [{ type: 'note_made' }], cost: { usd: 1, grok_pct_after: 90 } })) as ReportRefusal;
  assert.deepEqual([isRefused(noCost), noCost.reason, noCost.show_to_builder], [true, 'bad_input', COST_NEEDS_OUTCOME_LINE]);
  for (const args of [{}, { run_id: c.run_id }, { events: [] }, { note: 'nothing yet' }]) {
    const empty = (await send(p, { role: 'growth', ...args })) as ReportRefusal;
    assert.deepEqual([isRefused(empty), empty.reason, empty.show_to_builder], [true, 'bad_input', NOTHING_TO_REPORT_LINE], JSON.stringify(args));
  }
  assert.deepEqual(await counts(p), before);
  assert.equal((await check(p, 'cto')).nothing_due, false);
  // By step_id, with a key and a note: the events sit on the run, and the report event keeps the key and the note.
  const args = { step_id: c.step_id, report_key: 'growth-progress-1', note: 'half way', events: [{ type: 'list_built', payload: { count: 12 } }] };
  const first = await progress(p, args, at(60_000));
  assert.deepEqual([first.run_id, first.outcome, first.run_open, first.next_due, first.next_due_reason], [c.run_id, null, true, null, PROGRESS_REASON]);
  assert.deepEqual(await progress(p, args, at(120_000)), { ...first, already_reported: true });
  assert.deepEqual((await eventsOf(p)).map((e) => [e.type, String(e.run_id)]), [['list_built', c.run_id]]);
  const [own] = await sql()`SELECT payload - 'reply' AS payload, idempotency_key FROM brain_events WHERE project_id = ${p.id} AND type = 'report'`;
  assert.deepEqual([own.payload, own.idempotency_key], [{ role: 'growth', step_id: c.step_id, progress: true, note: 'half way' }, 'growth-progress-1']);
  const [run] = (await runsOf(p)).filter((r) => r.id === c.run_id);
  assert.deepEqual([run.status, run.outcome, run.finished_at, run.cost], ['running', null, null, null]);
  // Outside a step: stored with no run, and no report event is written for it.
  const events = (await counts(p)).events;
  const out = await progress(p, { events: [{ type: 'idea_noted' }] }, at(180_000));
  assert.deepEqual([out.run_id, out.outcome, 'run_open' in out, out.next_due_reason], [null, null, false, PROGRESS_REASON]);
  assert.equal((await counts(p)).events, events + 1);
  // A run that is not this role's, or not there, is refused as for any report.
  assert.equal(((await send(p, { role: 'cto', run_id: c.run_id, events: [{ type: 'note_made' }] })) as ReportRefusal).reason, 'no_run');
  // On a run already closed a progress report records its events and says so; the run is not changed.
  await ok(p, { role: 'growth', run_id: c.run_id, outcome: 'blocked' }, at(240_000));
  const late = await progress(p, { run_id: c.run_id, events: [{ type: 'late_note' }] }, at(300_000));
  assert.deepEqual([late.already_reported, late.outcome, 'run_open' in late, late.events[0].result], [true, 'blocked', false, 'stored']);
  // A stage change in a progress report closes the open runs of the stage it left, so the run is not said to be open.
  const q = await seed('validate');
  const g = await check(q, 'growth');
  const moved = await progress(q, { run_id: g.run_id, events: [{ type: 'founder_yes', payload: { gate: 'validate>build', quote: 'yes, build it' } }, { type: 'stage_change', payload: { to: 'build' } }] }, at(60_000));
  assert.deepEqual([moved.events.map((e) => e.result), 'run_open' in moved, moved.project.stage], [['stored', 'stored'], false, 'build']);
});

test('a cost that arrives after the run was closed is stored once, and the usage rule reads it; the outcome is not changed', { skip }, async () => {
  const p = await seed('validate');
  const r = await check(p, 'growth', at(-2 * HOUR));
  assert.equal(typeof r.run_id, 'string');
  // The old shape of the loop: the run is closed by the first report, with no cost.
  await ok(p, { role: 'growth', run_id: r.run_id, events: [{ type: 'demand_read' }] }, at(-HOUR));
  const late = await ok(p, { role: 'growth', run_id: r.run_id, outcome: 'failed', cost: { usd: 0.2, grok_pct_after: 90 } }, at(-HOUR / 4));
  assert.deepEqual([late.already_reported, late.outcome], [true, 'done']);
  let [run] = (await runsOf(p)).filter((x) => x.id === r.run_id);
  assert.deepEqual([run.status, run.outcome, run.finished_at?.toISOString(), run.cost], ['done', 'done', at(-HOUR).toISOString(), { usd: 0.2, grok_pct_after: 90 }]);
  // The usage rule and the Chief's cost line see it.
  const cto = await check(p, 'cto');
  assert.equal(cto.nothing_due, true);
  assert.match(cto.reason!, /75 percent/);
  assert.deepEqual((await check(p, 'chief')).cost_this_week, { usd: 0.2, minutes: 0, grok_pct_after: 90, runs_without_cost: 0 });
  // A stored cost is never replaced, and an empty one stores nothing.
  await ok(p, { role: 'growth', run_id: r.run_id, cost: { usd: 99, grok_pct_after: 1 } }, at(HOUR));
  [run] = (await runsOf(p)).filter((x) => x.id === r.run_id);
  assert.deepEqual(run.cost, { usd: 0.2, grok_pct_after: 90 });
  const q = await seed('validate');
  const g = await check(q, 'growth');
  await ok(q, { role: 'growth', run_id: g.run_id });
  await ok(q, { role: 'growth', run_id: g.run_id, cost: {} }, at(HOUR));
  assert.equal((await runsOf(q)).find((x) => x.id === g.run_id)!.cost, null);
});

test('second review: a blank report_key, step_id or run_id reads as not sent, but a closing report still names its run', { skip }, async () => {
  const p = await seed('validate');
  const run = await check(p, 'chief');
  // The reviewer's payload: the run by its id, the fields the bot has nothing for sent blank.
  const r = await ok(p, { role: 'chief', outcome: 'done', run_id: run.run_id, step_id: '', report_key: '', events: [{ type: 'bot_note', payload: { text: 'hello' } }] });
  assert.deepEqual([r.run_id, r.events.map((e) => e.result), 'already_reported' in r], [run.run_id, ['stored'], false]);
  // A blank run_id with a step_id: the step names the run.
  const next = await check(p, 'chief');
  assert.equal((await ok(p, { role: 'chief', outcome: 'done', run_id: '  ', step_id: next.step_id, report_key: ' ' })).run_id, next.run_id);
  // A progress report (no outcome) with blank ids is outside a step, as with none.
  for (const blank of ['', '   ', '\n\t', null]) {
    const again = await progress(p, { role: 'chief', run_id: blank, step_id: blank, report_key: blank, events: [{ type: 'bot_note' }] });
    assert.deepEqual([again.run_id, 'already_reported' in again], [null, false], JSON.stringify(blank));
  }
  // No key was stored for any of them, so none can collide.
  const keys = await sql()`SELECT idempotency_key FROM brain_events WHERE project_id = ${p.id} AND type = 'report'`;
  assert.equal(keys.every((k) => k.idempotency_key === null), true);
  // Targeted review: an outcome with a run_id sent blank and no step_id names no run, and is refused as it always was.
  const n = await counts(p);
  for (const bad of [{ run_id: '' }, { run_id: '   ' }, { run_id: '', step_id: '' }, { run_id: ' ', step_id: null, report_key: '' }]) {
    const no = await refused(p, { role: 'chief', outcome: 'done', ...bad });
    assert.equal(no.reason, 'bad_input', JSON.stringify(bad));
  }
  assert.deepEqual(await counts(p), n);
  // Sending no run_id at all is still a report outside a step.
  assert.equal((await ok(p, { role: 'chief', outcome: 'done' })).run_id, null);
  assert.equal((await ok(p, { role: 'chief', outcome: 'done', run_id: null, step_id: '' })).run_id, null);
  // Text that is not blank and is no id is still refused.
  for (const bad of [{ run_id: 'abc' }, { step_id: 'Not A Step' }, { run_id: ' 0 ' }]) assert.equal((await refused(p, { role: 'chief', outcome: 'done', ...bad })).reason, 'bad_input', JSON.stringify(bad));
});
