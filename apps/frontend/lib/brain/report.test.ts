/**
 * Brain v2.0 task 2: `report` as the deletion leaves it: the events of a report. Events are stored in order, each
 * with its own result; a side effect goes `intended` then `done` under one key; a retry writes nothing twice. The
 * order results, the drafts and the taps come with tasks 12 and 13.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { newPaymentTag, type Stage } from './projects';
import { ALREADY_RECORDED, EVENTS_MAX, INTENDED_FIRST, NOTHING_TO_REPORT_LINE, PAYLOAD_MAX_BYTES, readEvent, report, unstorable, type ReportRefusal, type ReportReply } from './report';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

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
  const r = await send(p, args, now);
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
}
async function refused(p: Seeded, args: Record<string, unknown>, now: Date = NOW): Promise<ReportRefusal> {
  const r = await send(p, args, now);
  assert.equal(isRefused(r), true, JSON.stringify(r));
  return r as ReportRefusal;
}
type Ev = { id: string; run_id: string | null; type: string; idempotency_key: string | null; state: string; source: string; channel: string | null; payload: Record<string, unknown>; created_at: Date };
/** The project's events, without the brain's own `report` rows and the seeded `founder_yes`. */
const eventsOf = (p: Seeded) =>
  sql()<Ev[]>`SELECT id, run_id, type, idempotency_key, state, source, channel, payload, created_at FROM brain_events
              WHERE project_id = ${p.id} AND type NOT IN ('report', 'founder_yes') ORDER BY id`;
const counts = async (p: Seeded) => {
  const [r] = await sql()`SELECT (SELECT count(*)::int FROM brain_runs WHERE project_id = ${p.id}) AS runs, (SELECT count(*)::int FROM brain_events WHERE project_id = ${p.id}) AS events`;
  return r as unknown as { runs: number; events: number };
};
/** The founder's yes to a refund, seeded as a row: the basis a refund request names (guards.ts). Its id. */
async function refundYes(p: Seeded): Promise<string> {
  const [e] = await sql()`
    INSERT INTO brain_events (project_id, type, state, source, payload, created_at)
    VALUES (${p.id}, 'founder_yes', 'done', 'trusted', ${sql().json({ gate: 'refund', quote: 'refund her' })}, ${at(-DAY)}) RETURNING id`;
  return String(e.id);
}
const refund = (basis: string, key: string, state: string, more: Record<string, unknown> = {}) => ({ type: 'refund_request', idempotency_key: key, state, basis, ...more });

test('a report stores its events with no run, and answers one result per event', { skip }, async () => {
  const p = await seed('validate');
  const r = await ok(p, { events: [{ type: 'legal_note', payload: { note: 'checked' } }] }, at(60_000));
  const [e] = await eventsOf(p);
  assert.deepEqual(r, { project: { slug: p.slug, stage: 'validate' }, events: [{ index: 0, type: 'legal_note', result: 'stored', duplicate: false, event_id: String(e.id) }] });
  assert.deepEqual([e.run_id, e.state, e.source, e.created_at.toISOString()], [null, 'done', 'trusted', at(60_000).toISOString()]);
  // No run is made, and with no report_key the report writes no row of its own.
  assert.deepEqual(await counts(p), { runs: 0, events: 1 });
});

test('duplicate idempotency key returns duplicate true and does not double-write', { skip }, async () => {
  const p = await seed('build');
  const yes = await refundYes(p);
  const first = await ok(p, { events: [refund(yes, 'refund-1', 'intended', { payload: { buyer: 'ada' } })] });
  assert.deepEqual([first.events[0].result, first.events[0].duplicate], ['stored', false]);
  const before = await counts(p);
  const again = await ok(p, { events: [refund(yes, 'refund-1', 'intended', { payload: { buyer: 'someone else' } })] }, at(60_000));
  assert.deepEqual(again.events, [{ index: 0, type: 'refund_request', result: 'duplicate', duplicate: true, event_id: first.events[0].event_id, reason: ALREADY_RECORDED }]);
  assert.equal(ALREADY_RECORDED, 'already recorded; do not act again');
  const rows = await eventsOf(p);
  // The stored payload names the yes that allowed it.
  assert.deepEqual(rows.map((e) => [e.payload, e.state]), [[{ buyer: 'ada', basis: yes }, 'intended']]);
  assert.deepEqual(await counts(p), before);
  // Twice in one report: the first is stored, the second is the duplicate.
  const both = await ok(p, { events: [refund(yes, 'refund-2', 'intended'), refund(yes, 'refund-2', 'intended')] });
  assert.deepEqual(both.events.map((e) => [e.result, e.duplicate]), [['stored', false], ['duplicate', true]]);
  // A plain event with a key follows the same rule; without a key every one is stored.
  const plain = await ok(p, { events: [{ type: 'qa_result', idempotency_key: 'qa-1' }, { type: 'qa_result', idempotency_key: 'qa-1' }, { type: 'qa_result' }, { type: 'qa_result' }] });
  assert.deepEqual(plain.events.map((e) => e.result), ['stored', 'duplicate', 'stored', 'stored']);
  // Another project may use the same key.
  const other = await seed('build');
  assert.equal((await ok(other, { events: [refund(await refundYes(other), 'refund-1', 'intended')] })).events[0].result, 'stored');
});

test('done without intended is rejected', { skip }, async () => {
  const p = await seed('build');
  const yes = await refundYes(p);
  const r = await ok(p, { events: [refund(yes, 'never-intended', 'done'), refund(yes, 'never-intended-2', 'failed')] });
  assert.deepEqual(r.events, [
    { index: 0, type: 'refund_request', result: 'rejected', reason: INTENDED_FIRST },
    { index: 1, type: 'refund_request', result: 'rejected', reason: INTENDED_FIRST },
  ]);
  assert.equal(INTENDED_FIRST, 'report intended first');
  assert.equal((await eventsOf(p)).length, 0);
});

test('intended then done updates one row; done twice is a duplicate; a different type on the same key is rejected', { skip }, async () => {
  const p = await seed('build');
  const yes = await refundYes(p);
  const a = await ok(p, { events: [refund(yes, 'd-1', 'intended', { payload: { buyer: 'ada' }, channel: 'other' })] });
  const done = await ok(p, { events: [refund(yes, 'd-1', 'done', { payload: { url: 'https://app.example', log: 'x'.repeat(600) } })] }, at(HOUR));
  assert.deepEqual(done.events, [{ index: 0, type: 'refund_request', result: 'stored', duplicate: false, event_id: a.events[0].event_id }]);
  let rows = await eventsOf(p);
  // What came with `done` is kept under result, cut like any reported text.
  const kept = { buyer: 'ada', basis: yes, done_at: at(HOUR).toISOString(), result: { url: 'https://app.example', log: 'x'.repeat(500), truncated: true } };
  assert.deepEqual(rows.map((e) => [e.state, e.payload, e.channel]), [['done', kept, 'other']]);
  const twice = await ok(p, { events: [refund(yes, 'd-1', 'done'), refund(yes, 'd-1', 'failed'), refund(yes, 'd-1', 'intended')] }, at(2 * HOUR));
  assert.deepEqual(twice.events.map((e) => [e.result, e.duplicate, e.reason]), [
    ['duplicate', true, ALREADY_RECORDED],
    ['rejected', undefined, 'already recorded as done'],
    ['duplicate', true, ALREADY_RECORDED],
  ]);
  assert.deepEqual((await eventsOf(p))[0].payload, kept);
  // failed is stamped the same way.
  await ok(p, { events: [refund(yes, 'd-2', 'intended')] });
  await ok(p, { events: [refund(yes, 'd-2', 'failed')] }, at(HOUR));
  rows = await eventsOf(p);
  assert.deepEqual([rows[1].state, rows[1].payload], ['failed', { basis: yes, failed_at: at(HOUR).toISOString() }]);
  // The key belongs to the type that took it.
  const cross = await ok(p, { events: [{ type: 'post', idempotency_key: 'd-1', state: 'intended', basis: yes }, { type: 'post', idempotency_key: 'd-1', state: 'done' }, { type: 'qa_result', idempotency_key: 'd-1' }] });
  for (const e of cross.events) {
    assert.equal(e.result, 'rejected');
    assert.match(e.reason!, /already used by a refund_request event/);
  }
  assert.equal((await eventsOf(p)).length, 2);
});

test('events are read one by one: a bad one is rejected and the rest are stored in order', { skip }, async () => {
  const p = await seed('sell');
  const r = await ok(p, {
    events: [
      { type: 'reply_seen', source: 'untrusted', payload: { text: 'hello' } },
      { type: 'Bad Type' },
      { type: 'deploy' },
      { type: 'deploy', idempotency_key: 'k' },
      { type: 'note_made', extra: 1 },
      'not an object',
      { type: 'checkin', payload: { playbook_version: '9.9' } },
      { type: 'report' },
      { type: 'day' },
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
    [8, 'day', 'rejected'],
    [9, 'big', 'rejected'],
    [10, 'nul', 'rejected'],
    [11, 'half', 'rejected'],
    [12, 'refund_request', 'rejected'],
    [13, 'sitting_done', 'stored'],
  ]);
  assert.match(r.events[2].reason!, /needs idempotency_key and state/);
  assert.match(r.events[7].reason!, /brain's own event type/);
  assert.match(r.events[9].reason!, /over 8000 bytes/);
  for (const e of r.events) if (e.result === 'rejected') assert.ok(e.reason && e.reason.length > 0 && !/[—–]/.test(e.reason), JSON.stringify(e));
  assert.deepEqual((await eventsOf(p)).map((e) => [e.type, e.state, e.source, e.channel, e.run_id]), [
    ['reply_seen', 'done', 'untrusted', null, null],
    ['sitting_done', 'done', 'trusted', null, null],
  ]);
});

test('readEvent and unstorable are pure checks', () => {
  assert.equal(unstorable({ a: ['ok', { b: 'fine' }] }), false);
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

test('a report_key makes the whole report repeat-safe, unkeyed plain events included', { skip }, async () => {
  const p = await seed('validate');
  const args = { report_key: 'day-1', events: [{ type: 'cards_made', payload: { count: 3 } }, { type: 'brief_sent' }] };
  const first = await ok(p, args, at(HOUR));
  assert.equal(first.already_reported, undefined);
  const before = await counts(p);
  assert.deepEqual(await ok(p, args, at(2 * HOUR)), { ...first, already_reported: true });
  assert.deepEqual(await counts(p), before);
  assert.deepEqual((await eventsOf(p)).map((e) => e.type), ['cards_made', 'brief_sent']);
  const [own] = await sql()`SELECT idempotency_key, payload FROM brain_events WHERE project_id = ${p.id} AND type = 'report'`;
  assert.equal(own.idempotency_key, 'day-1');
  assert.deepEqual(own.payload, { reply: JSON.parse(JSON.stringify(first)) });
  // Without a key, unkeyed plain events of a repeat are stored again: that is what the key is for.
  await ok(p, { events: [{ type: 'late_note' }] });
  await ok(p, { events: [{ type: 'late_note' }] });
  assert.equal((await eventsOf(p)).filter((e) => e.type === 'late_note').length, 2);
  // The key shares the events' key space: an event cannot take a report's key, nor a report an event's.
  const clash = await ok(p, { events: [{ type: 'qa_result', idempotency_key: 'day-1' }, { type: 'qa_result', idempotency_key: 'qa-9' }] });
  assert.deepEqual(clash.events.map((e) => e.result), ['rejected', 'stored']);
  assert.match(clash.events[0].reason!, /already used by a report event/);
  const count = await counts(p);
  assert.equal((await refused(p, { report_key: 'qa-9', events: [{ type: 'x_note' }] })).reason, 'bad_input');
  for (const report_key of ['x'.repeat(201), 'a\u0000b', 7]) assert.equal((await refused(p, { report_key, events: [{ type: 'x_note' }] })).reason, 'bad_input', JSON.stringify(report_key));
  assert.deepEqual(await counts(p), count);
  // A blank key reads as not sent. Another project may use the same key.
  assert.equal((await ok(p, { report_key: '  ', events: [{ type: 'x_note' }] })).already_reported, undefined);
  const q = await seed('validate');
  assert.equal((await ok(q, { report_key: 'day-1', events: [{ type: 'x_note' }] })).already_reported, undefined);
});

test('report refuses a caller with no founder, no project or unreadable input, and writes nothing', { skip }, async () => {
  const events = [{ type: 'x_note' }];
  const anon = await report({ builderId: null, installationId: 1, now: NOW }, { events });
  assert.equal((anon as ReportRefusal).reason, 'sign_in');
  assert.match((anon as ReportRefusal).agent_note, /call report again after the founder has signed in/);
  const lone = await founder();
  const none = await report({ builderId: lone, installationId: 1, now: NOW }, { events });
  assert.deepEqual([(none as ReportRefusal).reason, (none as ReportRefusal).show_to_builder], ['no_project', 'You have no project yet. Tell me your idea, or say none.']);
  const p = await seed('validate');
  // v1's fields are not read: no compatibility for v1 bots.
  for (const args of [{ events, role: 'chief' }, { events, outcome: 'done' }, { events, run_id: 1 }, { events, step_id: 'x' }, { events, note: 'x' }, { events, cost: {} }, { events: {} }, { events, extra: 1 }]) {
    const r = await refused(p, args);
    assert.equal(r.reason, 'bad_input', JSON.stringify(args));
    assert.match(r.agent_note, /fix it and call again/);
  }
  // A report that says nothing.
  for (const args of [{}, { events: [] }, { report_key: 'k' }]) assert.deepEqual([(await refused(p, args)).reason, (await refused(p, args)).show_to_builder], ['bad_input', NOTHING_TO_REPORT_LINE]);
  assert.deepEqual(await counts(p), { runs: 0, events: 0 });
  // A blank project reads as absent.
  for (const project of ['', '   ', '\n\t', null]) {
    const r = await report({ builderId: p.builderId, installationId: 1, now: NOW }, { project, events });
    assert.equal(isRefused(r), false, JSON.stringify(project));
    assert.equal((r as ReportReply).project.slug, p.slug);
  }
  // Another founder's project and an unknown one read the same.
  const other = await seed('validate');
  const theirs = await report({ builderId: p.builderId, installationId: 1, now: NOW }, { project: other.slug, events });
  const unknown = await report({ builderId: p.builderId, installationId: 1, now: NOW }, { project: 'no-such-project', events });
  assert.deepEqual(theirs, unknown);
  assert.equal((theirs as ReportRefusal).reason, 'not_found');
  // Two live projects and no name.
  await seed('build', { builderId: p.builderId });
  const which = (await report({ builderId: p.builderId, installationId: 1, now: NOW }, { events })) as ReportRefusal;
  assert.equal(which.reason, 'which_project');
  assert.match(which.show_to_builder, /^Which project\? You have /);
});

test('the 50 event cap', { skip }, async () => {
  const p = await seed('validate');
  const many = (k: number) => Array.from({ length: k }, (_, i) => ({ type: 'tick_seen', payload: { i } }));
  assert.equal((await refused(p, { events: many(EVENTS_MAX + 1) })).reason, 'bad_input');
  assert.deepEqual(await counts(p), { runs: 0, events: 0 });
  const r = await ok(p, { events: many(EVENTS_MAX) });
  assert.equal(r.events.length, 50);
  assert.ok(r.events.every((e, i) => e.index === i && e.result === 'stored'));
  assert.deepEqual((await eventsOf(p)).map((e) => e.payload.i), Array.from({ length: 50 }, (_, i) => i));
});

test('two concurrent reports: one key is stored once, and one report_key is taken once', { skip }, async () => {
  const p = await seed('build');
  const yes = await refundYes(p);
  const one = () => ok(p, { events: [refund(yes, 'race-1', 'intended')] });
  const [a, b] = await Promise.all([one(), one()]);
  assert.deepEqual([a.events[0].result, b.events[0].result].sort(), ['duplicate', 'stored']);
  assert.equal(a.events[0].event_id, b.events[0].event_id);
  assert.equal((await eventsOf(p)).length, 1);
  const q = await seed('validate');
  const twice = () => ok(q, { report_key: 'both-1', events: [{ type: 'once_seen' }, { type: 'keyed_seen', idempotency_key: 'seen-1' }] });
  const both = await Promise.all([twice(), twice()]);
  assert.deepEqual(both.map((r) => r.already_reported === true).sort(), [false, true]);
  assert.equal((await eventsOf(q)).length, 2);
});
