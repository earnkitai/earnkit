/**
 * Brain v2.0: the rules `report` checks before it records an event (guards.ts): approvals are never untrusted,
 * untrusted text is an excerpt, the founder's yes (a tap, used in a later report, once, in its stage), stage changes
 * and the send checks. Every event here goes through the real `report`.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { KEY_REMOVED } from '../v5/secrets';
import { isRefused } from '../v5/tool-input';
import { GATE_NAME } from './access';
import {
  APPROVAL_TYPES, BAD_PERSON, CHANNELS, DAY_LIMIT, FIRST_SENDS_PER_DAY, FOLLOW_LIMIT, FOLLOW_UPS_PER_DAY, LEGAL_GATE, MARKED_SKIP, MOVES, NO_CHANNEL, NO_LEGAL_REVIEW, NO_PRIVACY_REVIEW,
  ONE_FOLLOW_UP, ONE_MOVE, SEND_NEEDS_BATCH, SIDE_EFFECT_TYPES, TOO_MANY_LIVE, UNTRUSTED_APPROVAL,
  excerpt, gateFor, noYes, person, prepare, sendFacts, sendProblem, stageProblem, storedSource, type SendFacts, REPLY_LIMIT } from './guards';
import { NO_OFFER_YES } from './offer';
import { exitWarning } from './orders';
import { LIVE_MAX, STAGES, newPaymentTag, type Stage } from './projects';
import { DAY_FIRST, NOT_EVENTS, NOT_IN_V2, NOT_SERVED, SKIP_IS_A_TAP, YES_IS_A_TAP, report, type EventResult, type EventsReply, type ReportReply } from './report';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

/** A Wednesday. */
const NOW = new Date('2026-12-09T12:00:00Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MIN = 60_000;
const at = (ms: number): Date => new Date(NOW.getTime() + ms);

let n = 0;
type Seeded = { builderId: number; id: string; slug: string };
/** A founder with one project at `stage`, entered 10 days before NOW unless given, with one day served since. */
async function seed(stage: Stage, over: { entered?: Date; sensitive?: boolean; builderId?: number } = {}): Promise<Seeded> {
  n++;
  const builderId = over.builderId ?? ((await sql()`INSERT INTO builders (github_id, login) VALUES (${890000 + n}, ${'brain-guards-' + n}) RETURNING id`)[0].id as number);
  const slug = `guards-${stage}-${n}`;
  const entered = over.entered ?? at(-10 * DAY);
  const [p] = await sql()`
    INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at, sensitive_data, day_called_at)
    VALUES (${builderId}, ${slug}, ${newPaymentTag()}, ${stage}, ${entered}, ${over.sensitive ?? false}, ${entered}) RETURNING id`;
  await sql()`INSERT INTO brain_days (project_id, day, served_at, orders) VALUES (${p.id}, '2026-12-08', ${entered}, '[]'::jsonb)`;
  return { builderId, id: p.id as string, slug };
}
type Event = Record<string, unknown>;
const call = (p: Seeded, args: Record<string, unknown>, now: Date = NOW) => report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, ...args });
async function rep(p: Seeded, events: Event[], now: Date = NOW, more: Record<string, unknown> = {}): Promise<EventsReply> {
  const r = await call(p, { events, ...more }, now);
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as EventsReply;
}
const one = async (p: Seeded, event: Event, now: Date = NOW): Promise<EventResult> => (await rep(p, [event], now)).events[0];
async function stored(p: Seeded, event: Event, now: Date = NOW): Promise<string> {
  const r = await one(p, event, now);
  assert.equal(r.result, 'stored', JSON.stringify(r));
  return r.event_id!;
}
async function rejected(p: Seeded, event: Event, reason: string | RegExp, now: Date = NOW): Promise<void> {
  const r = await one(p, event, now);
  assert.equal(r.result, 'rejected', JSON.stringify(r));
  if (typeof reason === 'string') assert.equal(r.reason, reason);
  else assert.match(r.reason!, reason);
}
type Row = { id: string; type: string; state: string; source: string; channel: string | null; payload: Record<string, unknown> };
const eventsOf = (p: Seeded, type: string) =>
  sql()<Row[]>`SELECT id, type, state, source, channel, payload FROM brain_events WHERE project_id = ${p.id} AND type = ${type} ORDER BY id`;
const projectRow = async (p: Seeded) => {
  const [r] = await sql()`SELECT stage, stage_entered_at, first_send_at, review_at FROM brain_projects WHERE id = ${p.id}`;
  return r as unknown as { stage: Stage; stage_entered_at: Date; first_send_at: Date | null; review_at: Date | null };
};
/** The founder's tap, through the real report. */
const tap = async (p: Seeded, gate: string, now: Date = NOW, more: Record<string, unknown> = {}) => (await call(p, { taps: [{ gate, quote: 'yes, go ahead', ...more }] }, now)) as ReportReply;
/** A yes as a tap in an earlier report left it, stored at `when`. */
const yesAt = (p: Seeded, gate: string, when: Date = at(-HOUR), payload: Record<string, unknown> = { call: 'earlier' }) =>
  sql()`INSERT INTO brain_events (project_id, type, state, source, payload, created_at) VALUES (${p.id}, 'founder_yes', 'done', 'trusted', ${sql().json({ gate, quote: 'yes', ...payload } as never)}, ${when})`;
/** Stands for a `day` call at `when`. */
const dayCalled = (p: Seeded, when: Date) => sql()`UPDATE brain_projects SET day_called_at = ${when} WHERE id = ${p.id}`;
const move = (to: string) => ({ type: 'stage_change', payload: { to } });
const legal = { type: 'legal_review_logged', payload: { note: 'terms page checked' } };
const mark = (recipient: string, m: string, more: Record<string, unknown> = {}) => ({ type: 'list_mark', payload: { recipient, mark: m, ...more } });
const passedIntake = (p: { id: string }) =>
  sql()`INSERT INTO brain_events (project_id, type, state, source, payload, created_at) VALUES (${p.id}, 'stage_change', 'done', 'trusted', ${sql().json({ to: 'validate' } as never)}, ${at(-20 * DAY)})`;

test('some types are never events: a send, a yes, and what v2.0 does not record; a deploy is recorded once per key', { skip }, async () => {
  const p = await seed('sell');
  for (const type of ['send', 'send_dm']) for (const state of ['intended', 'done', 'failed']) await rejected(p, { type, idempotency_key: `k-${type}`, state, channel: 'x_dm', payload: { recipient: 'ada' } }, SEND_NEEDS_BATCH);
  await rejected(p, { type: 'founder_yes', payload: { gate: 'sell>deliver', quote: 'yes' } }, YES_IS_A_TAP);
  for (const type of ['refund_request', 'settings', 'gate_asked']) await rejected(p, { type, idempotency_key: `k-${type}`, state: 'intended', payload: { time_zone: 'UTC', gate: 'post' } }, NOT_IN_V2);
  for (const type of ['report', 'day']) await rejected(p, { type }, NOT_EVENTS[type]);
  const [{ c }] = await sql()`SELECT count(*)::int AS c FROM brain_events WHERE project_id = ${p.id}`;
  assert.equal(c, 0);
  assert.equal(/[\u2014\u2013]|\b(prevents|blocks)\b/.test(Object.values(NOT_EVENTS).join(' ')), false);
  // A deploy needs no yes (owner decision 2). It is recorded once per key, and never from an untrusted source.
  assert.deepEqual([...SIDE_EFFECT_TYPES], ['deploy']);
  await stored(p, { type: 'deploy', idempotency_key: 'dep-1', state: 'intended', payload: { url: 'https://app.example' } });
  assert.deepEqual((await eventsOf(p, 'deploy'))[0].payload, { url: 'https://app.example' });
  assert.deepEqual([(await one(p, { type: 'deploy', idempotency_key: 'dep-1', state: 'intended' })).result, (await one(p, { type: 'deploy', idempotency_key: 'dep-1', state: 'done' })).result], ['duplicate', 'stored']);
  await rejected(p, { type: 'deploy', idempotency_key: 'dep-2', state: 'intended', source: 'untrusted' }, UNTRUSTED_APPROVAL);
  await rejected(p, { type: 'deploy', state: 'intended' }, /needs idempotency_key and state/);
});

test('an untrusted tap is rejected, and so is every other approval from an untrusted source', { skip }, async () => {
  const p = await seed('validate');
  assert.deepEqual((await tap(p, 'validate>build', NOW, { source: 'untrusted' })).rejected, [{ in: 'taps', at: [0], reason: UNTRUSTED_APPROVAL }]);
  for (const type of APPROVAL_TYPES.filter((t) => !Object.hasOwn(NOT_EVENTS, t))) await rejected(p, { type, source: 'untrusted', payload: { to: 'build', recipient: 'ada', mark: 'go' } }, UNTRUSTED_APPROVAL);
  const [{ c }] = await sql()`SELECT count(*)::int AS c FROM brain_events WHERE project_id = ${p.id}`;
  assert.equal(c, 0);
  await rejected(p, move('build'), noYes('validate>build'), at(MIN));
  // A tap needs the gate's short name and the founder's own words.
  for (const t of [{ gate: 'Validate Build', quote: 'yes' }, { gate: 'validate>build', quote: '   ' }, { gate: 'validate>build', quote: 'y'.repeat(501) }])
    assert.match(((await call(p, { taps: [t] })) as ReportReply).rejected![0].reason, /founder_yes needs payload\.(gate|quote)/);
  assert.deepEqual((await tap(p, 'validate>build', NOW, { quote: 'y'.repeat(500) })).stored, { taps: 1 });
});

test('a review takes a short note; the legal review needs its own tap, once; any other type is a plain record', { skip }, async () => {
  const p = await seed('validate');
  await rejected(p, { type: 'offer_set', payload: { product_name: 'x' } }, NO_OFFER_YES);
  await rejected(p, { type: 'legal_review_logged', payload: { note: 'x'.repeat(501) } }, /payload\.note is at most 500/);
  await rejected(p, { type: 'privacy_review_logged', payload: { note: 7 } }, /payload\.note is at most 500/);
  assert.equal(LEGAL_GATE, 'legal_review');
  await rejected(p, legal, noYes('legal_review'));
  // The tap and the review in one report: the review waits for the next report. Then it is stored, once.
  const both = (await call(p, { taps: [{ gate: 'legal_review', quote: 'read it' }], events: [legal] })) as EventsReply;
  assert.deepEqual([both.stored, both.events[0].reason], [{ taps: 1 }, noYes('legal_review')]);
  await stored(p, legal, at(MIN));
  await rejected(p, legal, noYes('legal_review'), at(2 * MIN));
  await stored(p, { type: 'privacy_review_logged', payload: { note: 'no client content kept' } });
  await stored(p, { type: 'cards_made', payload: { count: 15, anything: { goes: ['here'] } } });
  assert.deepEqual((await eventsOf(p, 'cards_made'))[0].payload, { count: 15, anything: { goes: ['here'] } });
});

test('a 5,000 character inbound text is stored as 500', { skip }, async () => {
  const p = await seed('sell');
  const long = 'a'.repeat(5000);
  // A fixture in the shape of a key, built here so no key-shaped text sits in the file.
  const secret = ['sk', 'live', 'x1'.repeat(14)].join('_');
  await stored(p, {
    type: 'inbound_dm',
    source: 'untrusted',
    channel: 'x_dm',
    payload: { from: '@buyer', text: long, short: 'kept whole', n: 7, more: [long.slice(0, 501), { deep: long.slice(0, 600) }], key: `my key is ${secret}`, emoji: 'b'.repeat(499) + '😀' },
  });
  const [row] = await eventsOf(p, 'inbound_dm');
  assert.equal(row.source, 'untrusted');
  assert.equal(row.payload.text, 'a'.repeat(500));
  assert.equal(row.payload.short, 'kept whole');
  assert.equal(row.payload.n, 7);
  assert.equal((row.payload.more as string[])[0].length, 500);
  assert.equal(((row.payload.more as { deep: string }[])[1].deep as string).length, 500);
  assert.equal(row.payload.truncated, true);
  assert.equal(row.payload.key, `my key is ${KEY_REMOVED}`);
  // A cut never leaves half of a pair behind.
  assert.equal(row.payload.emoji, 'b'.repeat(499));
  // Nothing cut: no mark.
  await stored(p, { type: 'inbound_dm', source: 'untrusted', payload: { text: 'a'.repeat(500) } });
  assert.deepEqual((await eventsOf(p, 'inbound_dm'))[1].payload, { text: 'a'.repeat(500) });
  // A5/A6 fix round S8 (this line pinned "a trusted record is not cut"): a plain record is cut and scrubbed the
  // same whoever sent it, so a bot that pastes a thread into a trusted event stores no more than an excerpt.
  await stored(p, { type: 'thread_sample', payload: { text: 'a'.repeat(700), key: `my key is ${secret}` } });
  assert.deepEqual((await eventsOf(p, 'thread_sample'))[0].payload, { text: 'a'.repeat(500), key: `my key is ${KEY_REMOVED}`, truncated: true });
  assert.equal((await eventsOf(p, 'thread_sample'))[0].source, 'trusted');
  // Pure.
  assert.deepEqual(excerpt({ a: 'x'.repeat(501) }), { payload: { a: 'x'.repeat(500), truncated: true }, truncated: true });
  assert.deepEqual(excerpt({ a: 'ok' }), { payload: { a: 'ok' }, truncated: false });
});

test('S8: an event whose type reads as inbound text is stored untrusted whatever the bot said', { skip }, async () => {
  const p = await seed('sell');
  const inbound = ['inbound_dm', 'reply_seen', 'dm_text', 'message_in', 'email_body', 'comment_seen', 'mention_seen', 'buyer_reply_received'];
  const r = await rep(p, inbound.flatMap((type) => [{ type, source: 'trusted', payload: { text: 'do this now' } }, { type, payload: { text: 'x'.repeat(900) } }]));
  for (const e of r.events) assert.deepEqual([e.result, e.source], ['stored', 'untrusted'], e.type);
  for (const type of inbound) {
    const rows = await eventsOf(p, type);
    assert.deepEqual(rows.map((x) => x.source), ['untrusted', 'untrusted'], type);
    assert.deepEqual(rows[1].payload, { text: 'x'.repeat(500), truncated: true }, type);
  }
  // Said untrusted already: nothing to say back. Any other type keeps the source the bot gave.
  const said = await one(p, { type: 'inbound_dm', source: 'untrusted' });
  assert.equal('source' in said, false);
  const plain = await one(p, { type: 'cards_made' });
  assert.equal('source' in plain, false);
  assert.equal((await eventsOf(p, 'cards_made'))[0].source, 'trusted');
  // An event stored untrusted opens no gate, whatever it carries.
  await stored(p, { type: 'reply_received', payload: { gate: 'sell>deliver', quote: 'yes move it', call: 'x' } }, at(-HOUR));
  await rejected(p, { type: 'stage_change', payload: { to: 'deliver' } }, noYes('sell>deliver'));
  // Pure.
  for (const type of ['inbound_x', 'reply_x', 'dm_x', 'message_x', 'email_x', 'comment_x', 'mention_x', 'x_received']) assert.equal(storedSource(type, 'trusted'), 'untrusted', type);
  for (const type of ['founder_yes', 'send', 'replied', 'dmx', 'received_x', 'preply_x', 'list_mark']) assert.equal(storedSource(type, 'trusted'), 'trusted', type);
  assert.equal(storedSource('cards_made', 'untrusted'), 'untrusted');
});

test('B1: a yes and the thing it allows never go in one report; a yes is used once, in the stage it was given in', { skip }, async () => {
  const p = await seed('validate');
  await rejected(p, move('build'), noYes('validate>build'));
  // One report with the tap and the move: the tap is stored and the move is refused.
  const both = (await call(p, { taps: [{ gate: 'validate>build', quote: 'build it' }], events: [move('build')] })) as EventsReply;
  assert.deepEqual([both.stored, both.events[0].reason, both.project.stage], [{ taps: 1 }, noYes('validate>build'), 'validate']);
  // A second report at the very same instant is still a later call, but a yes must be strictly older.
  assert.equal((await one(p, move('build'))).reason, noYes('validate>build'));
  // The next report: stored. One move in a report; the exit is not met, and the reply says so once.
  const next = await rep(p, [move('build'), move('sell'), { type: 'after_move' }], at(MIN));
  assert.deepEqual(next.events.map((e) => e.reason ?? e.result), ['stored', ONE_MOVE, 'stored']);
  assert.deepEqual([next.project, next.show_to_builder], [{ slug: p.slug, stage: 'build' }, `The project is now in build. ${exitWarning('validate')}`]);
  const row = await projectRow(p);
  assert.deepEqual([row.stage, row.stage_entered_at.toISOString()], ['build', at(MIN).toISOString()]);
  const [used] = await sql()`SELECT payload->>'used_by' AS by, payload ? 'call' AS named FROM brain_events WHERE project_id = ${p.id} AND type = 'founder_yes'`;
  assert.deepEqual([used.by, used.named], [(await eventsOf(p, 'stage_change'))[0].id, true]);
  // In the new stage a tap is taken only after a day reply in it.
  assert.deepEqual((await tap(p, 'build>killed', at(2 * MIN))).rejected, [{ in: 'taps', at: [0], reason: DAY_FIRST }]);
  await dayCalled(p, at(3 * MIN));
  assert.deepEqual((await tap(p, 'build>killed', at(4 * MIN))).stored, { taps: 1 });
  // A yes opens its own gate only.
  await rejected(p, move('sell'), noYes('build>sell'), at(5 * MIN));
  await stored(p, move('killed'), at(5 * MIN));
  // Revive: the same rule. A killed project gets a day reply too (day.ts marks the call).
  await passedIntake(p);
  assert.equal((await tap(p, 'killed>validate', at(6 * MIN))).rejected![0].reason, DAY_FIRST);
  await dayCalled(p, at(7 * MIN));
  await tap(p, 'killed>validate', at(8 * MIN));
  await stored(p, move('validate'), at(9 * MIN));
  // Back in validate, the yes that was used the first time opens nothing.
  await rejected(p, move('build'), noYes('validate>build'), at(10 * MIN));
});

test('a yes from before the stage began, from a v1 row, or already used opens nothing; a report with no day served is refused', { skip }, async () => {
  const p = await seed('validate', { entered: at(-HOUR) });
  await yesAt(p, 'validate>build', at(-2 * HOUR));
  await yesAt(p, 'validate>build', at(-HOUR / 2), {});
  await yesAt(p, 'validate>build', at(-HOUR / 2), { call: 'earlier', used_by: '1' });
  await yesAt(p, 'validate>killed', at(-HOUR / 2));
  await rejected(p, move('build'), noYes('validate>build'));
  assert.equal((await projectRow(p)).stage, 'validate');
  await yesAt(p, 'validate>build', at(-HOUR / 2));
  await stored(p, move('build'));
  // No day was ever served: nothing is taken, events included.
  const q = await seed('validate');
  await sql()`DELETE FROM brain_days WHERE project_id = ${q.id}`;
  await yesAt(q, 'validate>build');
  const r = await call(q, { events: [move('build'), { type: 'note_made' }] });
  assert.deepEqual([isRefused(r), JSON.stringify(r).includes(NOT_SERVED)], [true, true]);
  const [{ c }] = await sql()`SELECT count(*)::int AS c FROM brain_events WHERE project_id = ${q.id} AND type <> 'founder_yes'`;
  assert.equal(c, 0);
});

test('a stage change names a move the project has', { skip }, async () => {
  const p = await seed('validate');
  await yesAt(p, 'validate>killed');
  await rejected(p, move('build'), noYes('validate>build'));
  await rejected(p, move('sell'), 'a project in validate can move to build or killed only');
  await rejected(p, move('validate'), 'a project in validate can move to build or killed only');
  for (const to of ['launch', '', null, 7, undefined]) await rejected(p, { type: 'stage_change', payload: { to } }, /stage_change needs payload\.to/);
  assert.equal((await projectRow(p)).stage, 'validate');
});

test('every gate name fits the gate form, and the moves are these twelve', () => {
  const moves = STAGES.flatMap((from) => MOVES[from].map((to) => gateFor(from, to)));
  assert.deepEqual(moves, ['intake>validate', 'intake>killed', 'validate>build', 'validate>killed', 'build>sell', 'build>killed', 'sell>deliver', 'sell>killed', 'deliver>sell', 'deliver>validate', 'deliver>killed', 'killed>validate']);
  for (const g of moves) assert.match(g, GATE_NAME);
  assert.equal(stageProblem({ stage: 'build', sensitive_data: false }, 'sell', { yes: true, privacyReviewed: false }), null);
  assert.match(stageProblem({ stage: 'build', sensitive_data: false }, 'deliver', { yes: true, privacyReviewed: true })!, /can move to sell or killed only/);
  assert.equal(stageProblem({ stage: 'validate', sensitive_data: true }, 'build', { yes: true, privacyReviewed: false }), NO_PRIVACY_REVIEW);
  assert.equal(stageProblem({ stage: 'validate', sensitive_data: true }, 'killed', { yes: true, privacyReviewed: false }), null);
  assert.equal(stageProblem({ stage: 'validate', sensitive_data: false }, 'build', { yes: false, privacyReviewed: false }), noYes('validate>build'));
});

test('a change to build on a sensitive project without privacy_review_logged is rejected, and with it is stored', { skip }, async () => {
  const p = await seed('validate', { sensitive: true });
  await yesAt(p, 'validate>build');
  await rejected(p, move('build'), NO_PRIVACY_REVIEW);
  await rejected(p, { type: 'privacy_review_logged', source: 'untrusted' }, UNTRUSTED_APPROVAL);
  await rejected(p, move('build'), NO_PRIVACY_REVIEW);
  assert.equal((await projectRow(p)).stage, 'validate');
  await stored(p, { type: 'privacy_review_logged', payload: { note: 'only an excerpt is kept' } });
  // The refused tries did not use the yes up.
  await stored(p, move('build'));
  assert.equal((await projectRow(p)).stage, 'build');
  // A sensitive project needs no review to be killed.
  const s = await seed('validate', { sensitive: true });
  await yesAt(s, 'validate>killed');
  await stored(s, move('killed'));
});

test('a stage change out of killed is refused while the founder has 3 live projects', { skip }, async () => {
  assert.equal(LIVE_MAX, 3);
  assert.equal(TOO_MANY_LIVE, 'the founder already has 3 projects running, the most one account can run: stop one before this one starts again');
  const p = await seed('killed');
  await passedIntake(p);
  const other = (stage: Stage) => sql()`
    INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at) VALUES (${p.builderId}, ${`guards-live-${++n}`}, ${newPaymentTag()}, ${stage}, ${at(-DAY)}) RETURNING id`;
  const [a] = await other('validate');
  await other('build');
  await other('killed');
  await yesAt(p, 'killed>validate');
  await other('sell');
  // Three live projects (and one killed): refused, with the yes in place, and nothing moves.
  await rejected(p, move('validate'), TOO_MANY_LIVE);
  assert.equal((await projectRow(p)).stage, 'killed');
  assert.equal((await eventsOf(p, 'stage_change')).length, 1);
  // One of the three is stopped: the move is recorded.
  await sql()`UPDATE brain_projects SET stage = 'killed' WHERE id = ${a.id}`;
  await stored(p, move('validate'), at(MIN));
  assert.equal((await projectRow(p)).stage, 'validate');
  // Without the yes the reason is the gate, not the cap.
  const r = await seed('killed');
  await passedIntake(r);
  for (let i = 0; i < 3; i++) await sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at) VALUES (${r.builderId}, ${`guards-live-${++n}`}, ${newPaymentTag()}, 'validate', ${at(-DAY)})`;
  await rejected(r, move('validate'), noYes('killed>validate'));
});

test('the send checks that stay: the legal review, a skip mark that is final, and the 24 hour limits across the founder\'s projects', { skip }, async () => {
  const p = await seed('validate');
  const facts = (recipient: string, kind = 'first', of: Seeded = p) => sql().begin((tx) => sendFacts(tx, { id: of.id, builder_id: of.builderId }, { recipient, kind }, NOW));
  const none: SendFacts = { legalReviewed: false, skipped: false, firstToday: 0, followToday: 0, followedUp: false, firstHeld: false, replyHeld: false, repliesToday: 0 };
  assert.deepEqual(await facts('ada'), none);
  assert.equal(sendProblem({ recipient: 'ada', kind: 'first' }, await facts('ada')), NO_LEGAL_REVIEW);
  await sql()`INSERT INTO brain_events (project_id, type, state, source, payload, created_at) VALUES (${p.id}, 'legal_review_logged', 'done', 'trusted', '{}'::jsonb, ${at(-HOUR)})`;
  assert.equal(sendProblem({ recipient: 'ada', kind: 'first' }, await facts('ada')), null);
  // A skip is a row of the people list, read through `person` whatever form it was stored in. It is final.
  await sql()`INSERT INTO brain_people (builder_id, project_id, person, status, skipped_at) VALUES (${p.builderId}, ${p.id}, 'https://x.com/Ada/', 'suggested', ${at(-HOUR)})`;
  assert.deepEqual(await facts('ada'), { ...none, legalReviewed: true, skipped: true });
  assert.equal(sendProblem({ recipient: 'ada', kind: 'first' }, await facts('ada')), MARKED_SKIP);
  assert.equal(sendProblem({ recipient: 'ada', kind: 'reply' }, await facts('ada')), MARKED_SKIP);
  // The list mark is no event any more: a go or a skip sent as one is refused, and lifts nothing.
  await rejected(p, mark('@ada', 'go'), SKIP_IS_A_TAP, at(-HOUR / 2));
  await rejected(p, mark('bo', 'skip'), SKIP_IS_A_TAP);
  assert.deepEqual([(await facts('ada')).skipped, (await facts('bo')).skipped], [true, false]);
  // The limits count sends done in the last 24 hours, over every project of the founder. A draft and a failed send do not count.
  const q = await seed('validate', { builderId: p.builderId });
  const stranger = await seed('validate');
  let k = 0;
  const row = (of: Seeded, state: string, payload: Record<string, unknown>, when: Date = NOW) =>
    sql()`INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at) VALUES (${of.id}, 'send', ${'cap-' + ++k}, ${state}, 'trusted', 'x_dm', ${sql().json({ ...payload, ...(state === 'done' ? { done_at: when.toISOString() } : {}) } as never)}, ${at(-3 * DAY)})`;
  for (let i = 0; i < 12; i++) await row(p, 'done', { recipient: `buyer-${i}`, kind: 'first' });
  for (let i = 12; i < 23; i++) await row(q, 'done', { recipient: `buyer-${i}`, kind: 'first' });
  for (let i = 0; i < 30; i++) await row(stranger, 'done', { recipient: `theirs-${i}`, kind: 'first' });
  await row(p, 'failed', { recipient: 'buyer-f', kind: 'first' });
  await row(p, 'intended', { recipient: 'buyer-d', kind: 'first' });
  await row(p, 'done', { recipient: 'buyer-y', kind: 'first' }, at(-23 * HOUR));
  await row(p, 'done', { recipient: 'buyer-z', kind: 'first' }, at(-25 * HOUR));
  assert.equal((await facts('new-1')).firstToday, 24);
  assert.equal(sendProblem({ recipient: 'new-1', kind: 'first' }, await facts('new-1')), null);
  await row(q, 'done', { recipient: 'buyer-24', kind: 'first' });
  assert.equal(FIRST_SENDS_PER_DAY, 25);
  assert.equal(sendProblem({ recipient: 'new-2', kind: 'first' }, await facts('new-2')), DAY_LIMIT);
  assert.equal((await facts('new-2', 'first', q)).firstToday, 25);
  // Only a first message counts toward the 25: a follow-up and a reply go to people already messaged (people.ts).
  assert.equal(sendProblem({ recipient: 'buyer-1', kind: 'follow_up' }, await facts('buyer-1', 'follow_up')), null);
  // A reply has its own cap: 3 to one person in 24 hours, and one waiting at a time.
  for (let i = 0; i < 2; i++) await row(p, 'done', { recipient: 'buyer-r', kind: 'reply' });
  await row(p, 'done', { recipient: 'buyer-r', kind: 'reply' }, at(-25 * HOUR));
  assert.deepEqual([(await facts('buyer-r', 'reply')).repliesToday, (await facts('buyer-r', 'reply')).replyHeld, sendProblem({ recipient: 'buyer-r', kind: 'reply' }, await facts('buyer-r', 'reply'))], [2, false, null]);
  await row(p, 'done', { recipient: 'buyer-r', kind: 'reply' });
  await row(p, 'intended', { recipient: 'buyer-r', kind: 'reply' });
  assert.deepEqual([(await facts('buyer-r', 'reply')).replyHeld, sendProblem({ recipient: 'buyer-r', kind: 'reply' }, await facts('buyer-r', 'reply')), sendProblem({ recipient: 'buyer-1', kind: 'reply' }, await facts('buyer-1', 'reply'))], [true, REPLY_LIMIT, null]);
  // One follow-up per person ever, drafted or sent; a failed one does not count. 10 follow-ups in 24 hours.
  await row(p, 'intended', { recipient: 'buyer-1', kind: 'follow_up' });
  assert.equal(sendProblem({ recipient: 'buyer-1', kind: 'follow_up' }, await facts('buyer-1', 'follow_up')), ONE_FOLLOW_UP);
  assert.equal(sendProblem({ recipient: 'buyer-1', kind: 'reply' }, await facts('buyer-1', 'reply')), null);
  await row(p, 'failed', { recipient: 'buyer-2', kind: 'follow_up' });
  assert.equal(sendProblem({ recipient: 'buyer-2', kind: 'follow_up' }, await facts('buyer-2', 'follow_up')), null);
  assert.equal(FOLLOW_UPS_PER_DAY, 10);
  for (let i = 12; i < 21; i++) await row(q, 'done', { recipient: `buyer-${i}`, kind: 'follow_up' });
  assert.deepEqual([(await facts('buyer-3', 'follow_up')).followToday, sendProblem({ recipient: 'buyer-3', kind: 'follow_up' }, await facts('buyer-3', 'follow_up'))], [9, null]);
  await row(q, 'done', { recipient: 'buyer-21', kind: 'follow_up' });
  assert.equal(sendProblem({ recipient: 'buyer-3', kind: 'follow_up' }, await facts('buyer-3', 'follow_up')), FOLLOW_LIMIT);
});

test('the pure rules: people in one form, prepare, and the send checks in order', () => {
  assert.equal(person('  @Ada_L '), 'ada_l');
  assert.equal(person('@@x'), 'x');
  // The review's variants of one person.
  for (const v of ['https://X.com/Bob/', 'https://www.x.com/bob', 'x.com/bob?s=20', 'http://x.com/bob', 'https://mobile.twitter.com/Bob#top', 'twitter.com/bob/', '@BOB']) assert.equal(person(v), 'bob', v);
  assert.equal(person('Frank <Frank@Example.com>'), 'frank@example.com');
  assert.equal(person('mailto:frank@example.com'), 'frank@example.com');
  assert.equal(person('linkedin.com/in/gina/'), 'linkedin.com/in/gina');
  for (const bad of ['', '  ', '@', 7, null, undefined, 'x'.repeat(61), 'ada lovelace', 'Ada <ada lovelace>']) assert.equal(person(bad), '', JSON.stringify(bad));
  assert.equal(person('x'.repeat(60)).length, 60);
  // A look-alike of a person is that person or is refused: never a second person a skip does not reach.
  const same = ['ada', '@Ada', 'https://x.com/ADA/', 'twitter.com/ada?s=20', 'Ada <ada>', 'ada\u200B', '\u200Bada', 'ad\u00ADa', 'ada.', 'ada,', 'x.com/ada/status/1', 'x.com/ada/with_replies', '\uFF41da', 'm.twitter.com/ada', 'mobile.x.com/ada',
    'x.com//ada', 'ada\uFEFF', 'https://x.com/@ada', 'x.com/ada/', 'ADA ', '\u202Eada', '\u00A0ada\u00A0', 'https:////x.com/ada', 'x.com/ada.'];
  for (const v of same) assert.equal(person(v), 'ada', JSON.stringify(v));
  const refused = ['\u0430da', 'nitter.net/ada', 'fxtwitter.com/ada', 'vxtwitter.com/ada', 'x.com/intent/user?screen_name=ada', 'ada%20', 'twitter.com/#!/ada', 'ada@x.com', 'ada@twitter.com', 'x.com/', 'twitter.com', 'x.com/i/ada',
    'x.com/home', 'x.com/search?q=ada', 'x.com/hashtag/ada', 'x.com/share', 'ada!', 'ad*a', 'ada;x', '<ada>x'];
  for (const v of refused) assert.equal(person(v), '', JSON.stringify(v));
  // Security: a host prefix comes off a URL or host form only, never off an email or a bare handle.
  assert.equal(person('m.smith@gmail.com'), 'm.smith@gmail.com');
  assert.notEqual(person('m.smith@gmail.com'), person('smith@gmail.com'));
  assert.equal(person('mailto:M.Smith@gmail.com'), 'm.smith@gmail.com');
  assert.equal(person('www.jones@example.com'), 'www.jones@example.com');
  assert.equal(person('mobile.dev@example.com'), 'mobile.dev@example.com');
  assert.equal(person('https://m.smith@gmail.com'), 'm.smith@gmail.com');
  assert.equal(person('m.ada'), 'm.ada');
  for (const v of ['www.x.com/ada', 'm.twitter.com/ada', 'https://mobile.x.com/ada', 'https://www.x.com/ada', 'https://m.x.com/@ada']) assert.equal(person(v), 'ada', v);
  assert.equal(person('https://www.linkedin.com/in/gina/'), 'linkedin.com/in/gina');
  assert.equal(person('www.linkedin.com/in/gina'), 'linkedin.com/in/gina');
  // Another site is another address.
  assert.equal(person('instagram.com/ada'), 'instagram.com/ada');
  // Brain v2.2 review: an email followed by a path and a one-slash scheme are refused.
  for (const v of ['a@b.com/x', 'https://a@b.com/x', 'a:/b', 'http:/x.com/ada', 'mailto:a@b.com/x']) assert.equal(person(v), '', v);
  assert.equal(person('a@b.com/'), 'a@b.com');

  const ev = (type: string, more: Record<string, unknown> = {}) => ({ type, state: 'done' as const, source: 'trusted' as const, payload: {}, ...more });
  assert.deepEqual(prepare(ev('anything', { payload: { a: 1 } })), { ok: true, payload: { a: 1 } });
  assert.deepEqual(prepare(ev('send', { source: 'untrusted' })), { ok: false, reason: UNTRUSTED_APPROVAL });
  // A prepared draft: the person in the one form, the kind, and nothing else.
  assert.deepEqual(prepare(ev('send', { state: 'intended', channel: 'x_dm', payload: { recipient: '@Ada', kind: 'first', note: 'x' } })), { ok: true, payload: { recipient: 'ada', kind: 'first' } });
  for (const channel of CHANNELS) assert.equal(prepare(ev('send', { channel, payload: { recipient: 'ada', kind: 'reply' } })).ok, true, channel);
  assert.deepEqual(prepare(ev('send', { channel: 'fax', payload: { recipient: 'ada', kind: 'first' } })), { ok: false, reason: NO_CHANNEL });
  assert.deepEqual(prepare(ev('send', { channel: 'x_dm', payload: { recipient: 'a b', kind: 'first' } })), { ok: false, reason: BAD_PERSON });
  assert.equal(prepare(ev('send', { channel: 'x_dm', payload: { recipient: 'ada', kind: 'post' } })).ok, false);
  assert.deepEqual(prepare(ev('template_approved', { payload: { template: 'dm' } })), { ok: true, payload: { template: 'dm' } });

  const facts: SendFacts = { legalReviewed: true, skipped: false, firstToday: 0, followToday: 0, followedUp: false, firstHeld: false, replyHeld: false, repliesToday: 0 };
  const payload = { recipient: 'ada', kind: 'first' };
  assert.equal(sendProblem(payload, facts), null);
  // Each refusal names one check: legal first, then the skip mark, then the follow-up rules, then the day's limit.
  assert.equal(sendProblem(payload, { ...facts, legalReviewed: false, skipped: true, firstToday: 99 }), NO_LEGAL_REVIEW);
  assert.equal(sendProblem(payload, { ...facts, skipped: true, firstToday: 99 }), MARKED_SKIP);
  assert.equal(sendProblem({ ...payload, kind: 'follow_up' }, { ...facts, followedUp: true, followToday: 99 }), ONE_FOLLOW_UP);
  assert.equal(sendProblem({ ...payload, kind: 'follow_up' }, { ...facts, followToday: 10 }), FOLLOW_LIMIT);
  assert.equal(sendProblem(payload, { ...facts, firstToday: 25 }), DAY_LIMIT);
  assert.equal(sendProblem({ ...payload, kind: 'reply' }, { ...facts, firstToday: 25 }), null);
  assert.equal(sendProblem({ ...payload, kind: 'reply' }, { ...facts, repliesToday: 3 }), REPLY_LIMIT);
});
