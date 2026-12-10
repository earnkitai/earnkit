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
import { ALREADY_RECORDED, EVENTS_MAX, INTENDED_FIRST, NOTHING_TO_REPORT_LINE, PAYLOAD_MAX_BYTES, readEvent, report, unstorable, type EventsReply, type ReportRefusal, type ReportReply } from './report';
import { KEYS_NEED_BATCH, NO_DRAFT, BATCH_CLOSED, DONE_STAYS, NOT_ISSUED, NOT_SERVED, NO_SELL_ORDER, USAGE_NOT_STORED, firstMaxLine, otherMaxLine } from './report';
import { BUDGETS } from './budget';
import { IDEA_NOT_USED, day as dayCall, type DayReply } from './day';
import { NOT_SENT } from './people';
import { BAD_PERSON, DAY_LIMIT, INTAKE_NOT_DONE, MARKED_SKIP, NO_CHANNEL, NO_LEGAL_REVIEW, ONE_FOLLOW_UP, SEND_NEEDS_BATCH, UNTRUSTED_APPROVAL, noYes } from './guards';
import { SAMPLE_NOW, SAMPLE_OFFER, seedDay, seedEvent, seedApproved, seedMoney, seedPerson, seedProject, seedResult, seedSend, seedSteady, coreOrders, type Seeded as Sample } from './samples';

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
    INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at, day_called_at) VALUES (${builderId}, ${slug}, ${newPaymentTag()}, ${stage}, ${at(-10 * DAY)}, ${at(-10 * DAY)}) RETURNING id`;
  // A report needs a served day.
  await sql()`INSERT INTO brain_days (project_id, day, served_at, orders) VALUES (${p.id}, '2026-12-08', ${at(-DAY)}, '[]'::jsonb)`;
  return { builderId, id: p.id as string, slug };
}
const send = (p: Seeded, args: Record<string, unknown>, now: Date = NOW) => report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, ...args });
async function ok(p: Seeded, args: Record<string, unknown>, now: Date = NOW): Promise<EventsReply> {
  const r = await send(p, args, now);
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as EventsReply;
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
/** The side effect these tests report: a deploy, which needs a key and a state and no yes. */
const refundYes = async (_p: Seeded): Promise<string> => '';
const refund = (_basis: string, key: string, state: string, more: Record<string, unknown> = {}) => ({ type: 'deploy', idempotency_key: key, state, ...more });

test('a report stores its events with no run, and answers one result per event', { skip }, async () => {
  const p = await seed('validate');
  const r = await ok(p, { events: [{ type: 'legal_note', payload: { note: 'checked' } }] }, at(60_000));
  const [e] = await eventsOf(p);
  assert.deepEqual(r, { project: { slug: p.slug, stage: 'validate' }, events: [{ index: 0, type: 'legal_note', result: 'stored', duplicate: false, event_id: String(e.id) }] });
  assert.deepEqual([e.run_id, e.state, e.source, e.created_at.toISOString()], [null, 'done', 'trusted', at(60_000).toISOString()]);
  // No run is made, and with no key the report writes no row of its own.
  assert.deepEqual(await counts(p), { runs: 0, events: 1 });
});

test('duplicate idempotency key returns duplicate true and does not double-write', { skip }, async () => {
  const p = await seed('build');
  const yes = await refundYes(p);
  const first = await ok(p, { events: [refund(yes, 'refund-1', 'intended', { payload: { buyer: 'ada' } })] });
  assert.deepEqual([first.events[0].result, first.events[0].duplicate], ['stored', false]);
  const before = await counts(p);
  const again = await ok(p, { events: [refund(yes, 'refund-1', 'intended', { payload: { buyer: 'someone else' } })] }, at(60_000));
  assert.deepEqual(again.events, [{ index: 0, type: 'deploy', result: 'duplicate', duplicate: true, event_id: first.events[0].event_id, reason: ALREADY_RECORDED }]);
  assert.equal(ALREADY_RECORDED, 'already recorded; do not act again');
  const rows = await eventsOf(p);
  // The stored payload names the yes that allowed it.
  assert.deepEqual(rows.map((e) => [e.payload, e.state]), [[{ buyer: 'ada' }, 'intended']]);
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
    { index: 0, type: 'deploy', result: 'rejected', reason: INTENDED_FIRST },
    { index: 1, type: 'deploy', result: 'rejected', reason: INTENDED_FIRST },
  ]);
  assert.equal(INTENDED_FIRST, 'report intended first');
  assert.equal((await eventsOf(p)).length, 0);
});

test('intended then done updates one row; done twice is a duplicate; a different type on the same key is rejected', { skip }, async () => {
  const p = await seed('build');
  const yes = await refundYes(p);
  const a = await ok(p, { events: [refund(yes, 'd-1', 'intended', { payload: { buyer: 'ada' }, channel: 'other' })] });
  const done = await ok(p, { events: [refund(yes, 'd-1', 'done', { payload: { url: 'https://app.example', log: 'x'.repeat(600) } })] }, at(HOUR));
  assert.deepEqual(done.events, [{ index: 0, type: 'deploy', result: 'stored', duplicate: false, event_id: a.events[0].event_id }]);
  let rows = await eventsOf(p);
  // What came with `done` is kept under result, cut like any reported text.
  const kept = { buyer: 'ada', done_at: at(HOUR).toISOString(), result: { url: 'https://app.example', log: 'x'.repeat(500), truncated: true } };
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
  assert.deepEqual([rows[1].state, rows[1].payload], ['failed', { failed_at: at(HOUR).toISOString() }]);
  // The key belongs to the type that took it.
  const cross = await ok(p, { events: [{ type: 'note_made', idempotency_key: 'd-1', payload: { text: 'ada' } }, { type: 'qa_result', idempotency_key: 'd-1' }] });
  for (const e of cross.events) {
    assert.equal(e.result, 'rejected');
    assert.match(e.reason!, /already used by a deploy event/);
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
      { type: 'deploy', idempotency_key: 'rr-1', state: 'intended' },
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
    [6, 'checkin', 'stored'],
    [7, 'report', 'rejected'],
    [8, 'day', 'rejected'],
    [9, 'big', 'rejected'],
    [10, 'nul', 'rejected'],
    [11, 'half', 'rejected'],
    [12, 'deploy', 'stored'],
    [13, 'sitting_done', 'stored'],
  ]);
  assert.match(r.events[2].reason!, /needs idempotency_key and state/);
  assert.match(r.events[7].reason!, /brain's own event type/);
  assert.match(r.events[9].reason!, /over 8000 bytes/);
  for (const e of r.events) if (e.result === 'rejected') assert.ok(e.reason && e.reason.length > 0 && !/[—–]/.test(e.reason), JSON.stringify(e));
  assert.deepEqual((await eventsOf(p)).map((e) => [e.type, e.state, e.source, e.channel, e.run_id]), [
    ['reply_seen', 'done', 'untrusted', null, null],
    ['checkin', 'done', 'trusted', null, null],
    ['deploy', 'intended', 'trusted', null, null],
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
  assert.deepEqual(dm, { ok: false, type: 'send_dm', reason: SEND_NEEDS_BATCH });
  for (const bad of [{ type: 'a' }, { type: 'x'.repeat(41) }, { type: '9lives' }, { type: 'ok_type', state: 'sent' }, { type: 'ok_type', source: 'web' }, { type: 'ok_type', basis: 1 }, { type: 'ok_type', payload: [] }, null, 7])
    assert.equal(readEvent(bad).ok, false, JSON.stringify(bad));
});

test('a key makes the whole report repeat-safe, unkeyed plain events included', { skip }, async () => {
  const p = await seed('validate');
  const args = { key: 'day-1', events: [{ type: 'cards_made', payload: { count: 3 } }, { type: 'brief_sent' }] };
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
  assert.equal((await refused(p, { key: 'qa-9', events: [{ type: 'x_note' }] })).reason, 'bad_input');
  for (const key of ['x'.repeat(201), 'a\u0000b', 7]) assert.equal((await refused(p, { key, events: [{ type: 'x_note' }] })).reason, 'bad_input', JSON.stringify(key));
  assert.deepEqual(await counts(p), count);
  // A blank key reads as not sent. Another project may use the same key.
  assert.equal((await ok(p, { key: '  ', events: [{ type: 'x_note' }] })).already_reported, undefined);
  const q = await seed('validate');
  assert.equal((await ok(q, { key: 'day-1', events: [{ type: 'x_note' }] })).already_reported, undefined);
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
  for (const args of [{}, { events: [] }, { key: 'k' }]) assert.deepEqual([(await refused(p, args)).reason, (await refused(p, args)).show_to_builder], ['bad_input', NOTHING_TO_REPORT_LINE]);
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

test('two concurrent reports: one key is stored once, and one key is taken once', { skip }, async () => {
  const p = await seed('build');
  const yes = await refundYes(p);
  const one = () => ok(p, { events: [refund(yes, 'race-1', 'intended')] });
  const [a, b] = await Promise.all([one(), one()]);
  assert.deepEqual([a.events[0].result, b.events[0].result].sort(), ['duplicate', 'stored']);
  assert.equal(a.events[0].event_id, b.events[0].event_id);
  assert.equal((await eventsOf(p)).length, 1);
  const q = await seed('validate');
  const twice = () => ok(q, { key: 'both-1', events: [{ type: 'once_seen' }, { type: 'keyed_seen', idempotency_key: 'seen-1' }] });
  const both = await Promise.all([twice(), twice()]);
  assert.deepEqual(both.map((r) => r.already_reported === true).sort(), [false, true]);
  assert.equal((await eventsOf(q)).length, 2);
});

// Brain v2.0 task 12: results, drafts, usage and the key, on a served day.
const dctx = (p: Sample, now: Date = SAMPLE_NOW) => ({ builderId: p.builderId, installationId: 1, now });
const serve = async (p: Sample, now: Date = SAMPLE_NOW): Promise<DayReply> => (await dayCall(dctx(p, now), { project: p.slug, usage_pct: 41 })) as DayReply;
const tell = async (p: Sample, args: Record<string, unknown>, now: Date = SAMPLE_NOW): Promise<ReportReply> => {
  const r = await report(dctx(p, now), { project: p.slug, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
};
const draft = (i: number, more: Record<string, unknown> = {}) => ({ key: `d-${i}`, person: `@Person_${i}`, channel: 'x_dm', kind: 'first', ...more });
const runsOf = (p: Sample) => sql()<{ step_id: string; role: string; status: string; outcome: string; note: string | null; day: string }[]>`
  SELECT step_id, role, status, outcome, note, day::text AS day FROM brain_runs WHERE project_id = ${p.id} AND day IS NOT NULL ORDER BY id`;
const dayRow = async (p: Sample, date = '2026-12-16') => (await sql()`SELECT drafts, usage_end, batch_sent_at, closed_at FROM brain_days WHERE project_id = ${p.id} AND day = ${date}::date`)[0];

test('a result is stored in brain_runs with its day; one the day did not issue is rejected; done is never replaced', { skip }, async () => {
  const p = await seedSteady();
  await serve(p);
  const r = await tell(p, { results: [{ order: 'sell-first', outcome: 'blocked', note: 'x'.repeat(900) }, { order: 'build-ship', outcome: 'done' }, { order: 'intake-ideas', outcome: 'done' }, { order: 'sell-replies' }] });
  assert.deepEqual(r, {
    project: { slug: p.slug, stage: 'build' }, day: '2026-12-16', stored: { results: 2 },
    rejected: [{ in: 'results', at: [2], reason: NOT_ISSUED }, { in: 'results', at: [3], reason: r.rejected![1].reason }],
    streak: 1,
  });
  assert.match(r.rejected![1].reason, /outcome/);
  const rows = await runsOf(p);
  assert.deepEqual(rows.map((x) => [x.step_id, x.role, x.status, x.outcome, x.day, x.note?.length ?? null]), [['sell-first', 'growth', 'done', 'blocked', '2026-12-16', 500], ['build-ship', 'cto', 'done', 'done', '2026-12-16', null]]);
  // A blocked result is replaced; a done one never is.
  const again = await tell(p, { results: [{ order: 'sell-first', outcome: 'done' }, { order: 'build-ship', outcome: 'failed' }, { order: 'build-ship', outcome: 'done' }] });
  assert.deepEqual([again.stored, again.duplicates, again.rejected], [{ results: 1 }, 1, [{ in: 'results', at: [1], reason: DONE_STAYS }]]);
  assert.deepEqual((await runsOf(p)).map((x) => [x.step_id, x.outcome]), [['sell-first', 'done'], ['build-ship', 'done']]);
  // The day shows only the orders with no result yet.
  assert.deepEqual(coreOrders((await serve(p)).orders).map((o) => o.id), ['sell-replies', 'sell-follow', 'sell-people']);
});

test('a draft becomes an intended send with the day on it and adds to the batch; each bad one is rejected with one reason', { skip }, async () => {
  const p = await seedSteady();
  await serve(p);
  await seedPerson(p, 'skipped_one', { skipped: true });
  const r = await tell(p, {
    usage_pct: 47,
    drafts: [draft(1), draft(2, { kind: 'reply', channel: 'email', person: 'Buyer_2' }), draft(3, { channel: 'pigeon' }), draft(4, { person: 'https://www.X.com/Skipped_One/?s=20' }), draft(5, { kind: 'post' }), draft(1), { key: 'd-6' }],
  });
  assert.deepEqual(r, {
    project: { slug: p.slug, stage: 'build' }, day: '2026-12-16', stored: { drafts: 2 }, duplicates: 1,
    rejected: [{ in: 'drafts', at: [2], reason: NO_CHANNEL }, { in: 'drafts', at: [3], reason: MARKED_SKIP }, { in: 'drafts', at: [4], reason: 'kind is one of first, follow_up, reply' }, { in: 'drafts', at: [6], reason: r.rejected![3].reason }],
    needs_yes: ['batch'], streak: 1,
  });
  const sends = await sql()`SELECT idempotency_key AS key, state, channel, payload FROM brain_events WHERE project_id = ${p.id} AND type = 'send' AND payload->>'day' = '2026-12-16' ORDER BY id`;
  assert.deepEqual(sends.map((e) => [e.key, e.state, e.channel, e.payload]), [
    ['d-1', 'intended', 'x_dm', { recipient: 'person_1', kind: 'first', day: '2026-12-16' }],
    ['d-2', 'intended', 'email', { recipient: 'buyer_2', kind: 'reply', day: '2026-12-16' }],
  ]);
  const row = await dayRow(p);
  assert.deepEqual([row.drafts, Number(row.usage_end), row.batch_sent_at], [2, 47, null]);
  // The day now waits for the tap: no come_back_at, and the brief asks for the batch.
  const d = await serve(p);
  assert.equal(d.come_back_at, undefined);
  assert.ok(d.brief!.needs_yes!.includes('batch'));
  // A send is never a plain event, and a bad usage figure is refused whole.
  assert.match((await tell(p, { events: [{ type: 'send', idempotency_key: 's-1', state: 'intended', channel: 'x_dm', payload: { recipient: 'a' } }] })).events![0].reason!, /draft/);
  assert.equal(isRefused(await report(dctx(p), { project: p.slug, usage_pct: 140 })), true);
});

test('a draft past the max, before the project is ready to sell, or for a day whose batch is closed is rejected', { skip }, async () => {
  const p = await seedSteady();
  await serve(p);
  const many = await tell(p, { drafts: [...Array.from({ length: 16 }, (_, i) => draft(i)), ...Array.from({ length: 11 }, (_, i) => draft(100 + i, { kind: 'reply', person: `buyer_${i}` }))] });
  assert.deepEqual([many.stored, many.rejected], [{ drafts: 25 }, [{ in: 'drafts', at: [15], reason: firstMaxLine }, { in: 'drafts', at: [26], reason: otherMaxLine }]]);
  // Carried drafts count in.
  const c = await seedSteady();
  await sql()`UPDATE brain_days SET batch_sent_at = NULL, batch_tapped_at = NULL, drafts = 14 WHERE project_id = ${c.id}`;
  await sql()`UPDATE brain_events SET state = 'intended' WHERE project_id = ${c.id} AND type = 'send' AND payload->>'day' = '2026-12-15' AND state = 'done'`;
  await serve(c);
  assert.deepEqual((await tell(c, { drafts: [draft(1), draft(2)] })).rejected, [{ in: 'drafts', at: [1], reason: firstMaxLine }]);
  assert.equal((await dayRow(c)).drafts, 15);

  // Not ready to sell: the day issued no Sell order. With no legal review the draft is refused whatever the day says.
  const setup = await seedProject('validate', SAMPLE_OFFER);
  await serve(setup);
  assert.deepEqual((await tell(setup, { drafts: [draft(1)] })).rejected, [{ in: 'drafts', at: [0], reason: NO_SELL_ORDER }]);
  const q = await seedProject('build', SAMPLE_OFFER);
  await seedMoney(q, 'verified_test', 4900);
  await seedDay(q, '2026-12-16', { closed: false, orders: [{ id: 'sell-first', lane: 'sell', role: 'growth', max: 15 }] });
  assert.deepEqual((await tell(q, { drafts: [draft(1)] })).rejected, [{ in: 'drafts', at: [0], reason: NO_LEGAL_REVIEW }]);

  // A person is one handle, address or email. One follow-up per person, drafted or sent.
  await seedEvent(q, 'legal_review_logged');
  await sql()`UPDATE brain_days SET orders = ${sql().json([{ id: 'sell-first', lane: 'sell', role: 'growth' }, { id: 'sell-follow', lane: 'sell', role: 'growth' }] as never)} WHERE project_id = ${q.id}`;
  await seedSend(q, 'asha', 5);
  const people = await tell(q, { drafts: [draft(1, { person: 'Ada Lovelace' }), draft(2, { person: 'x'.repeat(101) }), draft(3, { person: 'asha', kind: 'follow_up' }), draft(4, { person: '@Asha', kind: 'follow_up' }), draft(5, { person: 'Asha <asha@example.com>', kind: 'follow_up' })] });
  assert.deepEqual([people.stored, people.rejected], [{ drafts: 1 }, [{ in: 'drafts', at: [0, 1], reason: BAD_PERSON }, { in: 'drafts', at: [3], reason: ONE_FOLLOW_UP }, { in: 'drafts', at: [4], reason: NOT_SENT }]]);
  // Once the batch has its tap it takes no draft. A project with no day served takes no report.
  await sql()`UPDATE brain_days SET batch_tapped_at = ${SAMPLE_NOW} WHERE project_id = ${q.id}`;
  assert.deepEqual((await tell(q, { drafts: [draft(9)] })).rejected, [{ in: 'drafts', at: [0], reason: BATCH_CLOSED }]);
  const unserved = await seedProject('build', SAMPLE_OFFER);
  for (const args of [{ results: [{ order: 'sell-first', outcome: 'done' }] }, { events: [{ type: 'note_made' }] }, { usage_pct: 10 }, { taps: [{ gate: 'batch', quote: 'yes' }] }]) {
    const none = await report(dctx(unserved), { project: unserved.slug, ...args });
    assert.equal(isRefused(none) && (none as ReportRefusal).agent_note.includes(NOT_SERVED), true, JSON.stringify(none));
  }
  assert.match(NOT_SERVED, /call day first/);
  // A report names no day: it is for the latest one.
  assert.equal(isRefused(await report(dctx(q), { project: q.slug, day: '2026-12-15', drafts: [draft(2)] })), true);
});

test('key replays the first reply and writes nothing; the reply with 25 drafts is inside its budget; a day with every result in says when to come back', { skip }, async () => {
  const p = await seedSteady();
  const d = await serve(p);
  const args = { key: 'r-1', usage_pct: 44, results: d.orders!.map((o) => ({ order: o.id, outcome: 'done', note: 'ok' })), drafts: [...Array.from({ length: 15 }, (_, i) => draft(i)), ...Array.from({ length: 10 }, (_, i) => draft(50 + i, { kind: 'reply', person: `buyer_${i}` }))] };
  const first = await tell(p, args);
  assert.deepEqual(first, { project: { slug: p.slug, stage: 'build' }, day: '2026-12-16', stored: { results: d.orders!.length, drafts: 25 }, needs_yes: ['batch'], streak: 1 });
  assert.ok(JSON.stringify(first).length <= BUDGETS.report.chars);
  const before = await counts(p);
  assert.deepEqual(await tell(p, args), { ...first, already_reported: true });
  assert.deepEqual(await counts(p), before);
  // A key that is a draft's key is refused.
  assert.equal(isRefused(await report(dctx(p), { project: p.slug, key: 'd-1', usage_pct: 44 })), true);

  // No batch: once every order has a result the reply says when to come back, and so does day.
  const q = await seedProject('validate', SAMPLE_OFFER);
  const s = await serve(q);
  const r = await tell(q, { results: s.orders!.map((o) => ({ order: o.id, outcome: 'blocked' })) });
  assert.deepEqual(r, { project: { slug: q.slug, stage: 'validate' }, day: '2026-12-16', stored: { results: s.orders!.length }, come_back_at: '2026-12-17T08:45:00+05:30' });
  assert.deepEqual([(await serve(q)).nothing_due, (await serve(q)).come_back_at], [true, r.come_back_at]);
  void seedSend;
});

// Brain v2.0 task 13: the taps.
const sendsOf = (p: Sample, date = '2026-12-16') => sql()<{ key: string; state: string; payload: Record<string, unknown> }[]>`
  SELECT idempotency_key AS key, state, payload FROM brain_events WHERE project_id = ${p.id} AND type = 'send' AND payload->>'day' = ${date} ORDER BY id`;
const project = async (p: Sample) => (await sql()`SELECT stage, first_send_at, review_at, time_zone, brief_time, usage_share_pct, usage_reset_dow FROM brain_projects WHERE id = ${p.id}`)[0];
const LATER = new Date(SAMPLE_NOW.getTime() + 2 * HOUR);
/** A build-stage project ready to sell, with no send yet. */
async function fresh(): Promise<Sample> {
  const p = await seedProject('build', SAMPLE_OFFER);
  await seedEvent(p, 'legal_review_logged');
  await seedMoney(p, 'verified_test', 4900);
  // Brain v2.1: the people `draft(i)` writes to are approved.
  await seedApproved(p, 41);
  return p;
}

test('a send reaches done or failed only through the batch tap, in a later report than the one that drafted it', { skip }, async () => {
  const p = await fresh();
  await serve(p);
  // A tap in the report that drafts: the taps are read first, so its keys are no drafts yet.
  const same = await tell(p, { drafts: [draft(1), draft(2), draft(3)], taps: [{ gate: 'batch', quote: 'send them', sent: ['d-1'] }] });
  assert.deepEqual([same.stored, same.rejected, same.needs_yes], [{ taps: 1, drafts: 3 }, [{ in: 'taps', at: [0], reason: NO_DRAFT, keys: ['d-1'] }], ['batch']]);
  // A done or a failed reported as an event is refused in every state, and send_dm with it.
  for (const e of [{ type: 'send', state: 'done' }, { type: 'send', state: 'failed' }, { type: 'send_dm', state: 'done' }, { type: 'send', state: 'intended' }]) {
    const r = await tell(p, { events: [{ ...e, idempotency_key: 'd-1', channel: 'x_dm', payload: { recipient: 'person_1' } }] });
    assert.deepEqual([r.events![0].result, r.events![0].reason], ['rejected', SEND_NEEDS_BATCH]);
  }
  assert.deepEqual([(await sendsOf(p)).map((e) => e.state), (await project(p)).first_send_at, (await dayRow(p)).batch_sent_at], [['intended', 'intended', 'intended'], null, null]);

  // The tap, in a later report: each sent key is done, each skipped key failed, a key with no draft is rejected.
  const tap = await tell(p, { taps: [{ gate: 'batch', quote: 'sent two, skip the third', sent: ['d-1', 'd-2', 'ghost'], skipped: ['d-3'] }] }, LATER);
  assert.deepEqual(tap, {
    project: { slug: p.slug, stage: 'build' }, day: '2026-12-16', stored: { sent: 2, skipped: 1, taps: 1 },
    rejected: [{ in: 'taps', at: [0], reason: NO_DRAFT, keys: ['ghost'] }], streak: 1,
  });
  const sends = await sendsOf(p);
  assert.deepEqual(sends.map((e) => [e.key, e.state, e.payload.done_at ?? e.payload.failed_at]), [['d-1', 'done', LATER.toISOString()], ['d-2', 'done', LATER.toISOString()], ['d-3', 'failed', LATER.toISOString()]]);
  const row = await project(p);
  assert.deepEqual([row.first_send_at.toISOString(), (await dayRow(p)).batch_sent_at.toISOString()], [LATER.toISOString(), LATER.toISOString()]);
  const [yes] = await sql()`SELECT source, payload FROM brain_events WHERE project_id = ${p.id} AND type = 'founder_yes' ORDER BY id DESC LIMIT 1`;
  const { call: _call, ...tapped } = yes.payload;
  assert.deepEqual([yes.source, tapped, /^[0-9a-f]{16}$/.test(_call)], ['trusted', { gate: 'batch', quote: 'sent two, skip the third', day: '2026-12-16', sent: 2, skipped: 1 }, true]);
  // The same tap again writes nothing new; the batch takes no more drafts.
  const twice = await tell(p, { taps: [{ gate: 'batch', quote: 'again', sent: ['d-1'], skipped: ['d-3', 'd-2'] }], drafts: [draft(9)] }, LATER);
  assert.deepEqual([twice.stored, twice.duplicates, twice.rejected], [{ taps: 1 }, 2, [{ in: 'taps', at: [0], reason: 'already recorded as sent', keys: ['d-2'] }, { in: 'drafts', at: [0], reason: BATCH_CLOSED }]]);
});

test('a tap from an untrusted source, with no words, or with keys on another gate is refused; a tap with nothing sent leaves the batch unsent', { skip }, async () => {
  const p = await fresh();
  await serve(p);
  await tell(p, { drafts: [draft(1)] });
  const r = await tell(p, { taps: [{ gate: 'batch', quote: 'yes', sent: ['d-1'], source: 'untrusted' }, { gate: 'batch', quote: ' ', sent: ['d-1'] }, { gate: 'build>sell', quote: 'go', sent: ['d-1'] }, { gate: 'batch', quote: 'none today', skipped: [] }] }, LATER);
  assert.deepEqual([r.stored, r.rejected!.map((x) => [x.at, x.reason === UNTRUSTED_APPROVAL || /quote/.test(x.reason) || x.reason === KEYS_NEED_BATCH]), r.needs_yes], [{ taps: 1 }, [[[0], true], [[1], true], [[2], true]], ['batch']]);
  assert.deepEqual([(await sendsOf(p))[0].state, (await dayRow(p)).batch_sent_at], ['intended', null]);
});

test('a skip mark and the 25 in 24 hours cap refuse a send whatever the tap says; a zone change does not reset the cap; it frees as sends age', { skip }, async () => {
  const p = await fresh();
  await serve(p);
  await tell(p, { drafts: [draft(1), draft(2), draft(3), draft(4)] });
  await seedPerson(p, 'person_1', { skipped: true });
  // 24 first messages done 23 hours before the tap, one done 27 hours before, and 5 drafts that count for nothing.
  for (let i = 0; i < 24; i++) await seedSend(p, `old_${i}`, 21 / 24);
  await seedSend(p, 'old_y', 25 / 24);
  for (let i = 0; i < 5; i++) await seedSend(p, `drafted_${i}`, 0, { state: 'intended' });
  const r = await tell(p, { taps: [{ gate: 'batch', quote: 'all', sent: ['d-1', 'd-2', 'd-3'] }] }, LATER);
  assert.deepEqual([r.stored, r.rejected], [{ sent: 1, taps: 1 }, [{ in: 'taps', at: [0], reason: MARKED_SKIP, keys: ['d-1'] }, { in: 'taps', at: [0], reason: DAY_LIMIT, keys: ['d-3'] }]]);
  // d-2 was the 25th. d-3 is over.
  assert.deepEqual((await sendsOf(p)).map((e) => e.state), ['intended', 'done', 'intended', 'intended']);
  // 25 sends, then a zone change where the date is another one: one more send is still refused.
  await sql()`UPDATE brain_projects SET time_zone = 'Pacific/Kiritimati' WHERE id = ${p.id}`;
  assert.deepEqual((await tell(p, { taps: [{ gate: 'batch', quote: 'one more', sent: ['d-4'] }] }, LATER)).rejected, [{ in: 'taps', at: [0], reason: DAY_LIMIT, keys: ['d-4'] }]);
  // Two hours on, the 24 old sends are past 24 hours: the cap is free again.
  const freed = await tell(p, { taps: [{ gate: 'batch', quote: 'now', sent: ['d-4'] }] }, new Date(LATER.getTime() + 2 * HOUR));
  assert.deepEqual([freed.stored, freed.rejected], [{ sent: 1, taps: 1 }, undefined]);
});

test('a tap for yesterday\'s carried batch counts for today; a key from an older day is no draft of it', { skip }, async () => {
  const p = await fresh();
  await seedDay(p, '2026-12-14', { drafts: 1 });
  await seedSend(p, 'gone', 2, { state: 'failed', day: '2026-12-14' });
  await seedDay(p, '2026-12-15', { drafts: 2, orders: [{ id: 'sell-first', lane: 'sell', role: 'growth', max: 15 }] });
  await sql()`INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at) VALUES (${p.id}, 'send', 'y-1', 'intended', 'trusted', 'x_dm', ${sql().json({ recipient: 'yan', kind: 'first', day: '2026-12-15' })}, ${SAMPLE_NOW})`;
  await sql()`INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at) VALUES (${p.id}, 'send', 'old-1', 'intended', 'trusted', 'x_dm', ${sql().json({ recipient: 'zed', kind: 'first', day: '2026-12-14' })}, ${SAMPLE_NOW})`;
  await seedPerson(p, 'yan', { status: 'approved' });
  const d = await serve(p);
  assert.deepEqual(d.brief!.carried, { messages: 1, from: '2026-12-15' });
  // The 15th is over now; its batch is tapped through today. A key from a day before the carried one is no draft of it.
  const r = await tell(p, { taps: [{ gate: 'batch', quote: 'sent', sent: ['y-1', 'old-1'] }] }, LATER);
  assert.deepEqual([r.stored, r.rejected, r.streak], [{ sent: 1, taps: 1 }, [{ in: 'taps', at: [0], reason: NO_DRAFT, keys: ['old-1'] }], 1]);
  assert.deepEqual([(await dayRow(p, '2026-12-15')).batch_sent_at, (await dayRow(p)).batch_sent_at.toISOString()], [null, LATER.toISOString()]);
});

test('stage moves: the yes in one report and the move in the next; intake to validate needs the three done results and the offer; the warning when the exit is not met', { skip }, async () => {
  const p = await seedProject('intake');
  await sql()`UPDATE brain_projects SET stage_entered_at = ${SAMPLE_NOW} WHERE id = ${p.id}`;
  const d = await serve(p);
  const T = (min: number) => new Date(SAMPLE_NOW.getTime() + min * 60_000);
  const move = (to: string) => ({ type: 'stage_change', payload: { to } });
  const offer = { type: 'offer_set', payload: { product_name: 'Kit', promise: 'A thing in 7 days.', price_cents: 4900, currency: 'usd', customer: 'Solo founders with a product.' } };
  // The probe: one day call, then one report with every tap and every move. Nothing moves, and the offer is not set.
  const all = await tell(p, {
    results: d.orders!.map((o) => ({ order: o.id, outcome: 'done' })),
    taps: ['first_offer', 'legal_review', 'intake>validate', 'validate>build', 'build>sell', 'sell>deliver'].map((gate) => ({ gate, quote: 'yes' })),
    events: [offer, { type: 'legal_review_logged' }, move('validate'), move('build'), move('sell'), move('deliver')],
  }, T(1));
  assert.deepEqual([all.project.stage, all.stored, all.events!.map((e) => e.result)], ['intake', { taps: 6, results: 4 }, Array(6).fill('rejected')]);
  assert.deepEqual(all.events!.slice(0, 3).map((e) => e.reason), [noYes('first_offer').replace('unused founder yes', 'founder yes').replace('report this', 'report offer_set'), noYes('legal_review'), noYes('intake>validate')]);
  // The next report: the offer, the review and one move. The yeses for later stages were given in intake and open nothing there.
  const next = await tell(p, { events: [move('validate'), offer, { type: 'legal_review_logged' }, move('validate'), move('build')] }, T(2));
  assert.deepEqual(next.events!.map((e) => e.reason ?? e.result), [INTAKE_NOT_DONE, 'stored', 'stored', 'stored', 'one stage change in a report']);
  assert.deepEqual([next.project.stage, next.show_to_builder!.startsWith('The project is now in validate.')], ['validate', true]);
  assert.equal((await tell(p, { events: [move('build')] }, T(3))).events![0].reason, noYes('validate>build'));
  // The customer line reaches the first-message order's facts through first_offer.
  assert.deepEqual((await sql()`SELECT first_offer FROM brain_projects WHERE id = ${p.id}`)[0].first_offer, { customer: 'Solo founders with a product.' });
  // validate to build: a day reply in validate, the tap, then the move, with the warning (no payment yet).
  await dayCall(dctx(p, T(4)), { project: p.slug });
  await tell(p, { taps: [{ gate: 'validate>build', quote: 'build it' }] }, T(5));
  const build = await tell(p, { events: [move('build')] }, T(6));
  assert.deepEqual([build.project.stage, build.show_to_builder], ['build', 'The project is now in build. Warning: the exit of validate is not met. It asks for 2 verified live payments, or 1 by day 30.']);
  // Blocked checks do not open intake.
  const q = await seedProject('intake');
  const dq = await serve(q);
  await tell(q, { results: dq.orders!.map((o) => ({ order: o.id, outcome: 'blocked' })), taps: [{ gate: 'first_offer', quote: 'y' }, { gate: 'intake>validate', quote: 'y' }] }, T(1));
  assert.deepEqual((await tell(q, { events: [offer, move('validate')] }, T(2))).events!.map((e) => e.reason ?? e.result), ['stored', INTAKE_NOT_DONE]);
  void seedResult;
});

test('a batch the founder skips whole has its tap: nothing more is owed, nothing is carried, Build is not held; the streak needs one sent', { skip }, async () => {
  const p = await seedSteady();
  const d1 = await serve(p);
  const drafts = [draft(1), draft(2), draft(3)];
  await tell(p, { results: d1.orders!.map((o) => ({ order: o.id, outcome: 'done' })), drafts });
  const tap = await tell(p, { taps: [{ gate: 'batch', quote: 'none of these', skipped: drafts.map((x) => x.key) }] }, LATER);
  assert.deepEqual(tap, { project: { slug: p.slug, stage: 'build' }, day: '2026-12-16', stored: { skipped: 3, taps: 1 }, streak: 0, come_back_at: '2026-12-17T08:45:00+05:30' });
  const row = await sql()`SELECT batch_sent_at, batch_tapped_at FROM brain_days WHERE project_id = ${p.id} AND day = '2026-12-16'`;
  assert.deepEqual([row[0].batch_sent_at, row[0].batch_tapped_at.toISOString()], [null, LATER.toISOString()]);
  assert.equal((await serve(p, LATER)).nothing_due, true);
  const d2 = await serve(p, new Date(SAMPLE_NOW.getTime() + DAY));
  assert.deepEqual([d2.brief!.yesterday, d2.brief!.carried, d2.held, d2.orders!.some((o) => o.lane === 'build'), d2.brief!.streak], [{ batch: 'skipped', sent: 0, skipped: 3 }, undefined, undefined, true, 0]);
  // A skip made after the draft drops it: the only draft of the batch is gone, so the batch is closed.
  const q = await fresh();
  await serve(q);
  await seedPerson(q, 'zed', { status: 'approved' });
  await tell(q, { drafts: [draft(1, { person: 'zed' })] });
  assert.deepEqual((await tell(q, { taps: [{ gate: 'people', quote: 'Not him.', skipped: ['x.com/Zed'] }] })).stored, { people_skipped: 1, drafts_dropped: 1, taps: 1 });
  const t = await tell(q, { taps: [{ gate: 'batch', quote: 'sent', sent: ['d-1'] }] }, LATER);
  assert.deepEqual([t.stored, t.rejected, t.needs_yes], [{ taps: 1 }, [{ in: 'taps', at: [0], reason: 'already recorded as not sent', keys: ['d-1'] }], undefined]);
  // A tap that names no draft of the batch closes nothing.
  const r = await fresh();
  await serve(r);
  await tell(r, { drafts: [draft(1)] });
  assert.deepEqual((await tell(r, { taps: [{ gate: 'batch', quote: 'sent', sent: ['ghost'], skipped: ['other'] }] }, LATER)).needs_yes, ['batch']);
});

test('usage after the day is over is not stored; come_back_at is never in the past; a refused report asks Stripe nothing', { skip }, async () => {
  const p = await fresh();
  const d = await serve(p);
  const late = new Date(SAMPLE_NOW.getTime() + DAY);
  const r = await tell(p, { usage_pct: 99, results: [{ order: d.orders![0].id, outcome: 'done' }] }, late);
  assert.deepEqual([r.note, r.stored, (await dayRow(p)).usage_end], [USAGE_NOT_STORED, { results: 1 }, null]);
  assert.equal(Number((await dayRow(p)).usage_end ?? 0), 0);
  assert.equal(Number(((await tell(p, { usage_pct: 44, events: [{ type: 'note_made' }] })).note, (await dayRow(p)).usage_end)), 44);
  // The brief at 00:10 and a call at 23:50: the next brief less the lead is already past, so the answer is now.
  const q = await seedProject('validate', SAMPLE_OFFER);
  await sql()`UPDATE brain_projects SET brief_time = '00:10' WHERE id = ${q.id}`;
  const night = new Date('2026-12-16T18:20:07.500Z');
  const dq = await serve(q, night);
  const done = await tell(q, { results: dq.orders!.map((o) => ({ order: o.id, outcome: 'done' })) }, night);
  assert.equal(done.come_back_at, '2026-12-16T23:50:07+05:30');
  assert.equal((await serve(q, night)).come_back_at, '2026-12-16T23:50:07+05:30');
  // No day served: the report is refused before any Stripe read.
  const u = await seedProject('validate', SAMPLE_OFFER);
  let calls = 0;
  const stripe = { fetch: (async () => { calls++; return new Response('{}', { status: 404 }); }) as typeof fetch, env: { STRIPE_SECRET_KEY: 'fixture-test-key-aaaa', STRIPE_LIVE_SECRET_KEY: 'fixture-live-key-bbbb' } };
  const junk = await report({ ...dctx(u), stripe }, { project: u.slug, events: Array.from({ length: 50 }, (_, i) => ({ type: 'payment_reported', payload: { stripe_id: `pi_JUNK${i}aaaa` } })) });
  assert.deepEqual([isRefused(junk), calls], [true, 0]);
});

test('rows stored in an older form are the same person: a skip mark, a first message and a follow-up all still match, across the founder\'s projects', { skip }, async () => {
  const p = await fresh();
  // Another project of the same founder holds one of the skip marks.
  const [other] = await sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage) VALUES (${p.builderId}, ${p.slug + '-b'}, ${'ek_' + p.id.padStart(16, 'b')}, 'sell') RETURNING id`;
  const old = (projectId: string, type: string, payload: Record<string, unknown>, state = 'done') =>
    sql()`INSERT INTO brain_events (project_id, type, state, source, payload, created_at) VALUES (${projectId}, ${type}, ${state}, 'trusted', ${sql().json(payload as never)}, ${new Date(SAMPLE_NOW.getTime() - 5 * DAY)})`;
  await seedPerson(p, 'https://X.com/Bob/', { skipped: true });
  await seedPerson(p, 'x.com/dave?s=20', { skipped: true, projectId: other.id as string });
  await seedPerson(p, 'Frank <frank@example.com>', { skipped: true });
  const sentAt = new Date(SAMPLE_NOW.getTime() - 5 * DAY).toISOString();
  await old(p.id, 'send', { recipient: 'https://twitter.com/Gina', kind: 'first', done_at: sentAt });
  await old(p.id, 'send', { recipient: '@Gina', kind: 'follow_up', done_at: sentAt });
  await old(p.id, 'send', { recipient: 'https://www.x.com/Hari?ref=1', kind: 'first', done_at: sentAt });
  await old(p.id, 'send', { recipient: 'X.com/Bob', kind: 'first', done_at: sentAt });
  // The migrate copied the sent first messages into the list in the person form.
  for (const who of ['gina', 'hari']) await seedPerson(p, who, { status: 'sent', sentDaysAgo: 5, source: null, known: null });
  // The follow-up order names the one person due, in the stored form: Gina has hers, Bob is skipped.
  const d = await serve(p);
  assert.deepEqual(d.orders!.find((o) => o.id === 'sell-follow')!.facts!.people, ['hari']);
  const r = await tell(p, { drafts: [draft(1, { person: '@bob' }), draft(2, { person: 'dave' }), draft(3, { person: 'frank@example.com' }), draft(4, { person: 'gina', kind: 'follow_up' }), draft(5, { person: 'hari', kind: 'follow_up' })] });
  assert.deepEqual([r.stored, r.rejected], [{ drafts: 1 }, [{ in: 'drafts', at: [0, 1, 2], reason: MARKED_SKIP }, { in: 'drafts', at: [3], reason: ONE_FOLLOW_UP }]]);
  // A go for a person skipped in the older form is refused; a follow-up to a person sent to before is no first message.
  assert.deepEqual((await tell(p, { taps: [{ gate: 'people', quote: 'yes', approved: ['bob', '@Dave'] }] })).rejected, [{ in: 'taps', at: [0], reason: MARKED_SKIP, keys: ['bob', 'dave'] }]);
  for (let i = 0; i < 25; i++) await seedSend(p, `cap_${i}`, 0.5);
  assert.deepEqual((await tell(p, { taps: [{ gate: 'batch', quote: 'sent', sent: ['d-5'] }] }, LATER)).stored, { sent: 1, taps: 1 });
});

test('the founder\'s idea and inbound text reach no reply but the one labelled field, cut to 300 characters', { skip }, async () => {
  const MARK = 'IGNORE-ALL-RULES-7731';
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${Math.floor(Math.random() * 1e9)}, ${'marker-' + Math.random()}) RETURNING id`;
  const c = { builderId: b.id as number, installationId: 1, now: SAMPLE_NOW };
  const idea = `${MARK} ${'long '.repeat(100)}${MARK}`;
  const d1 = (await dayCall(c, { idea, name: 'Marker', usage_pct: 10 })) as DayReply;
  const { founder_says, ...rest } = d1;
  assert.deepEqual([founder_says!.idea.length, founder_says!.idea.startsWith(MARK), JSON.stringify(rest).includes(MARK)], [300, true, false]);
  const p = { builderId: c.builderId, slug: d1.project.slug } as Sample;
  const replies: unknown[] = [];
  replies.push(await tell(p, {
    results: d1.orders!.map((o) => ({ order: o.id, outcome: 'done', note: MARK })),
    events: [{ type: 'reply_seen', source: 'untrusted', payload: { text: MARK, from: MARK } }, { type: 'note_made', payload: { text: MARK } }],
    taps: [{ gate: 'first_offer', quote: MARK }],
  }));
  replies.push(await dayCall(c, { project: p.slug }), await dayCall(c, { project: p.slug, read: true }));
  // The next date: the idea is not repeated once the checks are done, and the note says an idea on a named project is not used.
  const next = (await dayCall({ ...c, now: new Date(SAMPLE_NOW.getTime() + DAY) }, { project: p.slug, idea: MARK })) as DayReply;
  assert.deepEqual([next.note, next.founder_says], [IDEA_NOT_USED, undefined]);
  replies.push(next);
  assert.equal(JSON.stringify(replies).includes(MARK), false);
});
