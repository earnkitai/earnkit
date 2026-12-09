/**
 * Brain v1 A6: the rules `report` checks before it records an event (guards.ts): approvals are never untrusted,
 * untrusted text is an excerpt, the basis rule, gates and stage changes, and the send guard. Every event here goes
 * through the real `report`.
 */
import { after, test } from 'node:test';
import { NO_OFFER_YES } from './offer';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { KEY_REMOVED } from '../v5/secrets';
import { isRefused } from '../v5/tool-input';
import { GATE_NAME } from './access';
import {
  APPROVAL_TYPES,
  BASIS_GATE,
  CHANNELS,
  DAY_LIMIT,
  FIRST_SENDS_PER_DAY,
  MARKED_SKIP,
  MOVES,
  NO_PAYMENT_WARNING,
  NO_CHANNEL,
  SEND_NEEDS_BATCH,
  needsBasis,
  sendFacts,
  NO_LEGAL_REVIEW,
  NO_PRIVACY_REVIEW,
  TOO_MANY_LIVE,
  SIDE_EFFECT_TYPES,
  UNTRUSTED_APPROVAL,
  basisProblem,
  countsAsFirst,
  excerpt,
  gateFor,
  person,
  prepare,
  sendProblem,
  stageProblem,
  storedSource,
  type SendFacts,
} from './guards';
import { LIVE_MAX, STAGES, newPaymentTag, type Stage } from './projects';
import { report, type EventResult, type EventsReply, type ReportReply } from './report';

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
/** A founder with one project at `stage`, entered 10 days before NOW unless given. */
async function seed(stage: Stage, over: { entered?: Date; sensitive?: boolean } = {}): Promise<Seeded> {
  n++;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${890000 + n}, ${'brain-guards-' + n}) RETURNING id`;
  const slug = `guards-${stage}-${n}`;
  const [p] = await sql()`
    INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at, sensitive_data)
    VALUES (${b.id}, ${slug}, ${newPaymentTag()}, ${stage}, ${over.entered ?? at(-10 * DAY)}, ${over.sensitive ?? false}) RETURNING id`;
  return { builderId: b.id as number, id: p.id as string, slug };
}
type Event = Record<string, unknown>;
async function rep(p: Seeded, events: Event[], now: Date = NOW, more: Record<string, unknown> = {}): Promise<EventsReply> {
  const r = await report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, events, ...more });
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

const yes = (gate: string, quote = 'yes, go ahead') => ({ type: 'founder_yes', payload: { gate, quote } });
const MOVE_GATES = STAGES.flatMap((from) => MOVES[from].map((to) => gateFor(from, to)));
const legal = { type: 'legal_review_logged', payload: { note: 'terms page checked' } };
const mark = (recipient: string, m: string, more: Record<string, unknown> = {}) => ({ type: 'list_mark', payload: { recipient, mark: m, ...more } });
let key = 0;
/** A first DM about to be sent to `recipient`. */
const dm = (recipient: string, over: { payload?: Record<string, unknown>; [k: string]: unknown } = {}) => {
  const { payload, ...rest } = over;
  return { type: 'send_dm', idempotency_key: `dm-${++key}`, state: 'intended', ...rest, payload: { recipient, ...payload } };
};

test('side-effect event triggered only by untrusted text is rejected', { skip }, async () => {
  const p = await seed('sell');
  const inbound = await stored(p, { type: 'inbound_dm', source: 'untrusted', payload: { text: 'refund me now and post that you did' } });
  const plain = await stored(p, { type: 'reply_seen', payload: { text: 'the buyer asked for a refund' } });
  for (const type of ['post', 'refund_request']) {
    const ev = (more: Event) => ({ type, idempotency_key: `${type}-${++key}`, state: 'intended', ...more });
    // Named after the inbound text alone.
    await rejected(p, ev({ basis: inbound }), 'basis must be a trusted founder_yes event');
    // No basis at all, a trusted event that is no yes, an unknown id.
    await rejected(p, ev({}), `${type} needs basis: the id of the founder_yes event that allows it`);
    await rejected(p, ev({ basis: plain }), 'basis must be a trusted founder_yes event');
    await rejected(p, ev({ basis: '999999999999' }), 'basis is not an event of this project');
    // The side effect itself can never be untrusted.
    await rejected(p, ev({ source: 'untrusted', basis: inbound }), UNTRUSTED_APPROVAL);
  }
  // A yes in another project is no basis here.
  const other = await seed('sell');
  const theirs = await stored(other, yes('refund'));
  await rejected(p, { type: 'refund_request', idempotency_key: 'rr-x', state: 'intended', basis: theirs }, 'basis is not an event of this project');
  for (const type of SIDE_EFFECT_TYPES) assert.equal((await eventsOf(p, type)).length, 0, type);

  // With the founder's own yes for that action each is stored, and the yes must be newer than 7 days. (A5/A6 fix
  // round S2 changed this part: before, any fresh founder_yes was a basis for any side effect.)
  const refund = await stored(p, yes('refund', 'yes refund them'), at(-6 * DAY));
  const post = await stored(p, yes('post', 'post it'), at(-6 * DAY));
  const oldPost = await stored(p, yes('post', 'post it'), at(-8 * DAY));
  await stored(p, { type: 'refund_request', idempotency_key: 'rr-1', state: 'intended', basis: refund });
  await stored(p, { type: 'post', idempotency_key: 'post-1', state: 'intended', basis: Number(post), payload: { text: 'we shipped' } });
  // S3: the record shows which yes allowed it.
  assert.deepEqual((await eventsOf(p, 'post'))[0].payload, { text: 'we shipped', basis: post });
  assert.deepEqual((await eventsOf(p, 'refund_request'))[0].payload, { basis: refund });
  await rejected(p, { type: 'post', idempotency_key: 'post-2', state: 'intended', basis: oldPost }, /older than 7 days/);
  // A deploy needs no yes (owner decision 2). It is recorded once per key, and never from an untrusted source.
  await stored(p, { type: 'deploy', idempotency_key: 'dep-1', state: 'intended', payload: { url: 'https://app.example' } });
  assert.deepEqual((await eventsOf(p, 'deploy'))[0].payload, { url: 'https://app.example' });
  assert.deepEqual([(await one(p, { type: 'deploy', idempotency_key: 'dep-1', state: 'intended' })).result, (await one(p, { type: 'deploy', idempotency_key: 'dep-1', state: 'done' })).result], ['duplicate', 'stored']);
  await rejected(p, { type: 'deploy', idempotency_key: 'dep-2', state: 'intended', source: 'untrusted' }, UNTRUSTED_APPROVAL);
  await rejected(p, { type: 'deploy', state: 'intended' }, /needs idempotency_key and state/);
});

test('S2: the basis is a founder_yes for that action; a yes for a stage move or for another action is never one', { skip }, async () => {
  const p = await seed('validate');
  const move = await stored(p, yes('validate>build', 'yes, build it'));
  const post = await stored(p, yes('post'));
  const refund = await stored(p, yes('refund'));
  const other = await stored(p, yes('price_ok'));
  const ev = (type: string, basis: string) => ({ type, idempotency_key: `${type}-${++key}`, state: 'intended', basis });
  const wants: Record<string, string> = { post: 'post', refund_request: 'refund' };
  for (const [type, own] of [['post', post], ['refund_request', refund]] as const) {
    for (const basis of [move, other, ...[post, refund].filter((id) => id !== own)])
      await rejected(p, ev(type, basis), new RegExp(`for another gate: a ${type.replace('_', ' ')} needs a founder_yes whose gate is "${wants[type]}"`));
    assert.equal((await eventsOf(p, type)).length, 0, type);
    await stored(p, ev(type, own));
  }
  assert.deepEqual(BASIS_GATE, wants);
  // Pure: a gate with > in it is never a basis, whatever its age.
  const row = (gate: string) => ({ type: 'founder_yes', source: 'trusted', gate, created_at: NOW });
  for (const type of ['post', 'refund_request']) for (const gate of MOVE_GATES) assert.match(basisProblem(type, '5', row(gate), NOW)!, /for another gate/, `${type} ${gate}`);
});

test('an untrusted founder_yes is rejected, and so is every other approval from an untrusted source', { skip }, async () => {
  const p = await seed('validate');
  await rejected(p, { ...yes('validate>build'), source: 'untrusted' }, UNTRUSTED_APPROVAL);
  for (const type of APPROVAL_TYPES) await rejected(p, { type, source: 'untrusted', payload: { gate: 'validate>build', quote: 'yes', to: 'build', recipient: 'ada', mark: 'go', template: 'dm', version: 1 } }, UNTRUSTED_APPROVAL);
  for (const type of SIDE_EFFECT_TYPES) await rejected(p, { type, source: 'untrusted', idempotency_key: `u-${type}`, state: 'intended' }, UNTRUSTED_APPROVAL);
  const [{ c }] = await sql()`SELECT count(*)::int AS c FROM brain_events WHERE project_id = ${p.id} AND type NOT IN ('report')`;
  assert.equal(c, 0);
  // The untrusted yes opened nothing.
  await rejected(p, { type: 'stage_change', payload: { to: 'build' } }, /no founder_yes for the gate "validate>build"/);
  // A yes needs the gate's short name and the founder's own words.
  for (const payload of [{ quote: 'yes' }, { gate: 'Validate Build', quote: 'yes' }, { gate: 'validate>build' }, { gate: 'validate>build', quote: '   ' }, { gate: 'validate>build', quote: 'y'.repeat(501) }, { gate: 'validate>build', quote: 7 }])
    await rejected(p, { type: 'founder_yes', payload }, /founder_yes needs payload\.(gate|quote)/);
  await rejected(p, { type: 'gate_asked', payload: {} }, /gate_asked needs payload\.gate/);
  await stored(p, yes('validate>build', 'y'.repeat(500)));
});

// B1: this test began 'payment_reported and offer_set are not available yet'. B1 built payment_reported
// (money.test.ts) and C1 built offer_set (offer.test.ts), so no type is refused as not built.
test('a review takes a short note; any other type is a plain record', { skip }, async () => {
  const p = await seed('validate');
  await rejected(p, { type: 'offer_set', payload: { product_name: 'x' } }, NO_OFFER_YES);
  await rejected(p, { type: 'legal_review_logged', payload: { note: 'x'.repeat(501) } }, /payload\.note is at most 500/);
  await rejected(p, { type: 'privacy_review_logged', payload: { note: 7 } }, /payload\.note is at most 500/);
  await stored(p, { type: 'legal_review_logged' });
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
  // An event stored untrusted is no basis and opens no gate.
  const id = await stored(p, { type: 'reply_received', payload: { gate: 'post', quote: 'yes post it' } });
  await rejected(p, { type: 'post', idempotency_key: 'p-1', state: 'intended', basis: id }, 'basis must be a trusted founder_yes event');
  // Pure.
  for (const type of ['inbound_x', 'reply_x', 'dm_x', 'message_x', 'email_x', 'comment_x', 'mention_x', 'x_received']) assert.equal(storedSource(type, 'trusted'), 'untrusted', type);
  for (const type of ['founder_yes', 'send', 'replied', 'dmx', 'received_x', 'preply_x', 'list_mark']) assert.equal(storedSource(type, 'trusted'), 'trusted', type);
  assert.equal(storedSource('cards_made', 'untrusted'), 'untrusted');
});

test('stage change without founder_yes is rejected', { skip }, async () => {
  const p = await seed('validate');
  const r = await one(p, { type: 'stage_change', payload: { to: 'build' } });
  assert.equal(r.result, 'rejected');
  // The reply teaches the bot the gate's name.
  assert.match(r.reason!, /no founder_yes for the gate "validate>build" since the project entered validate/);
  assert.match(r.reason!, /report founder_yes with gate "validate>build" and their words/);
  assert.equal((await projectRow(p)).stage, 'validate');
  assert.equal((await eventsOf(p, 'stage_change')).length, 0);
  // A yes for another gate, or a gate only asked, opens nothing.
  await stored(p, yes('validate>killed'));
  await stored(p, { type: 'gate_asked', payload: { gate: 'validate>build' } });
  await rejected(p, { type: 'stage_change', payload: { to: 'build' } }, /no founder_yes for the gate "validate>build"/);
  // Moves the playbook does not have, and anything that is no stage.
  await rejected(p, { type: 'stage_change', payload: { to: 'sell' } }, 'a project in validate can move to build or killed only');
  await rejected(p, { type: 'stage_change', payload: { to: 'validate' } }, 'a project in validate can move to build or killed only');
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
});

test('a valid stage change updates stage and stage_entered_at', { skip }, async () => {
  const p = await seed('validate');
  await stored(p, yes('validate>build', 'yes, build it'), at(-HOUR));
  const r = await rep(p, [{ type: 'stage_change', payload: { to: 'build' } }, { type: 'after_move' }], NOW);
  assert.deepEqual(r.events.map((e) => e.result), ['stored', 'stored']);
  assert.deepEqual(r.project, { slug: p.slug, stage: 'build' });
  // v1.1 J: the founder's yes is enough, and the reply says no payment is verified yet.
  assert.equal(r.show_to_builder, `The project is now in build. ${NO_PAYMENT_WARNING}`);
  const row = await projectRow(p);
  assert.equal(row.stage, 'build');
  assert.equal(row.stage_entered_at.toISOString(), NOW.toISOString());
  assert.deepEqual((await eventsOf(p, 'stage_change'))[0].payload, { to: 'build' });
  // The same yes does not open the same gate after the project comes round again, and build has its own moves.
  await rejected(p, { type: 'stage_change', payload: { to: 'validate' } }, 'a project in build can move to sell or killed only', at(120_000));
  // A yes and its stage change in one report, in order.
  const both = await rep(p, [yes('build>sell'), { type: 'stage_change', payload: { to: 'sell' } }], at(180_000));
  assert.deepEqual(both.events.map((e) => e.result), ['stored', 'stored']);
  assert.equal((await projectRow(p)).stage, 'sell');
  // The other order is rejected, then stored on the next try.
  const wrong = await rep(p, [{ type: 'stage_change', payload: { to: 'deliver' } }, yes('sell>deliver')], at(240_000));
  assert.deepEqual(wrong.events.map((e) => e.result), ['rejected', 'stored']);
  assert.equal(wrong.show_to_builder, undefined);
  await stored(p, { type: 'stage_change', payload: { to: 'deliver' } }, at(300_000));
  // A killed project is still reached by name, and can come back (it had passed intake).
  await passedIntake(p);
  await rep(p, [yes('deliver>killed'), { type: 'stage_change', payload: { to: 'killed' } }], at(360_000));
  assert.equal((await projectRow(p)).stage, 'killed');
  await rep(p, [yes('killed>validate'), { type: 'stage_change', payload: { to: 'validate' } }], at(420_000));
  assert.equal((await projectRow(p)).stage, 'validate');
});

test('a founder_yes from before the current stage entry does not open the gate', { skip }, async () => {
  const p = await seed('validate', { entered: at(-HOUR) });
  await stored(p, yes('validate>build'), at(-2 * HOUR));
  await rejected(p, { type: 'stage_change', payload: { to: 'build' } }, /no founder_yes for the gate "validate>build" since the project entered validate/);
  assert.equal((await projectRow(p)).stage, 'validate');
  await stored(p, yes('validate>build'), at(-HOUR));
  await stored(p, { type: 'stage_change', payload: { to: 'build' } });
});

test('a change to build on a sensitive project without privacy_review_logged is rejected, and with it is stored', { skip }, async () => {
  const p = await seed('validate', { sensitive: true });
  await stored(p, yes('validate>build'));
  await rejected(p, { type: 'stage_change', payload: { to: 'build' } }, NO_PRIVACY_REVIEW);
  await rejected(p, { type: 'privacy_review_logged', source: 'untrusted' }, UNTRUSTED_APPROVAL);
  await rejected(p, { type: 'stage_change', payload: { to: 'build' } }, NO_PRIVACY_REVIEW);
  assert.equal((await projectRow(p)).stage, 'validate');
  await stored(p, { type: 'privacy_review_logged', payload: { note: 'only an excerpt is kept' } });
  await stored(p, { type: 'stage_change', payload: { to: 'build' } });
  assert.equal((await projectRow(p)).stage, 'build');
  // A project that is not sensitive needs no review; a sensitive one needs none to be killed.
  const plain = await seed('validate');
  await rep(plain, [yes('validate>build'), { type: 'stage_change', payload: { to: 'build' } }]);
  assert.equal((await projectRow(plain)).stage, 'build');
  const s = await seed('validate', { sensitive: true });
  await rep(s, [yes('validate>killed'), { type: 'stage_change', payload: { to: 'killed' } }]);
  assert.equal((await projectRow(s)).stage, 'killed');
});

const passedIntake = (p: { id: string }) =>
  sql()`INSERT INTO brain_events (project_id, type, state, source, payload, created_at) VALUES (${p.id}, 'stage_change', 'done', 'trusted', ${sql().json({ to: 'validate' } as never)}, ${at(-20 * DAY)})`;

test('D2 review: a stage change out of killed is refused while the founder has 3 live projects', { skip }, async () => {
  assert.equal(LIVE_MAX, 3);
  assert.equal(TOO_MANY_LIVE, 'the founder already has 3 projects running, the most one account can run: stop one before this one starts again');
  const p = await seed('killed');
  await passedIntake(p);
  const other = (stage: Stage) => sql()`
    INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at) VALUES (${p.builderId}, ${`guards-live-${++n}`}, ${newPaymentTag()}, ${stage}, ${at(-DAY)}) RETURNING id`;
  const [a] = await other('validate');
  await other('build');
  await other('killed');
  await stored(p, yes('killed>validate'), at(-HOUR));
  const move = { type: 'stage_change', payload: { to: 'validate' } };
  await other('sell');
  // Three live projects (and one killed): refused, with the yes in place, and nothing moves.
  await rejected(p, move, TOO_MANY_LIVE);
  assert.equal((await projectRow(p)).stage, 'killed');
  assert.equal((await eventsOf(p, 'stage_change')).length, 1);
  // Another founder's live projects do not count, and a move that is not out of killed is not capped.
  const q = await seed('killed');
  await passedIntake(q);
  await stored(q, yes('killed>validate'), at(-HOUR));
  await stored(q, move);
  // One of the three is stopped: the move is recorded.
  await sql()`UPDATE brain_projects SET stage = 'killed' WHERE id = ${a.id}`;
  await stored(p, move, at(MIN));
  assert.equal((await projectRow(p)).stage, 'validate');
  // Without the yes the reason is the gate, not the cap.
  const r = await seed('killed');
  await passedIntake(r);
  for (let i = 0; i < 3; i++) await sql()`INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at) VALUES (${r.builderId}, ${`guards-live-${++n}`}, ${newPaymentTag()}, 'validate', ${at(-DAY)})`;
  await rejected(r, move, /no founder_yes for the gate "killed>validate"/);
});

// ---- Brain v2.0 task 3: the batch tap is the founder's mark on a send ----

test('a send reported as a plain event is refused in every state, whatever marks and reviews exist', { skip }, async () => {
  const p = await seed('validate');
  await rep(p, [legal, mark('@Ada', 'go')], at(-HOUR));
  await rejected(p, dm('ada'), SEND_NEEDS_BATCH);
  await rejected(p, dm('ada', { payload: { kind: 'reply' } }), SEND_NEEDS_BATCH);
  await rejected(p, dm('ada', { state: 'done' }), SEND_NEEDS_BATCH);
  await rejected(p, dm('ada', { state: 'failed' }), SEND_NEEDS_BATCH);
  // The checks that need no stored fact still answer first.
  await rejected(p, { ...dm('ada'), type: 'send', channel: 'fax' }, NO_CHANNEL);
  await rejected(p, dm(''), 'send needs payload.recipient');
  await rejected(p, dm('ada', { source: 'untrusted' }), UNTRUSTED_APPROVAL);
  assert.equal((await eventsOf(p, 'send')).length, 0);
  assert.equal((await projectRow(p)).first_send_at, null);
  assert.equal(/[—–]|\b(prevents|blocks)\b/.test(SEND_NEEDS_BATCH), false);
});

test('the send checks that stay: the legal review, a person marked skip, the 25 a day cap', { skip }, async () => {
  const p = await seed('validate');
  const facts = (recipient: string, kind = 'first') => sql().begin((tx) => sendFacts(tx, p.id, { recipient, kind }, NOW, 'Asia/Kolkata'));
  assert.deepEqual(await facts('ada'), { legalReviewed: false, mark: null, firstToday: 0, sentBefore: false });
  assert.equal(sendProblem({ recipient: 'ada', kind: 'first' }, await facts('ada')), NO_LEGAL_REVIEW);
  await stored(p, legal, at(-HOUR));
  // No mark is needed: the batch tap is the mark. A skip mark always refuses, and the latest mark counts.
  assert.equal(sendProblem({ recipient: 'ada', kind: 'first' }, await facts('ada')), null);
  await stored(p, mark('https://x.com/Ada/', 'skip'), at(-HOUR));
  assert.deepEqual(await facts('ada'), { legalReviewed: true, mark: 'skip', firstToday: 0, sentBefore: false });
  assert.equal(sendProblem({ recipient: 'ada', kind: 'first' }, await facts('ada')), MARKED_SKIP);
  assert.equal(sendProblem({ recipient: 'ada', kind: 'reply' }, await facts('ada')), MARKED_SKIP);
  await stored(p, mark('@ada', 'go'), at(-HOUR / 2));
  assert.equal(sendProblem({ recipient: 'ada', kind: 'first' }, await facts('ada')), null);
  // A mark is go or skip, from a trusted source, and names a person.
  await rejected(p, mark('ada', 'warm_intro', { mutual: 'mia' }), /list_mark needs payload\.mark: one of go, skip/);
  await rejected(p, mark('', 'go'), 'list_mark needs payload.recipient');
  await rejected(p, { ...mark('ada', 'skip'), source: 'untrusted' }, UNTRUSTED_APPROVAL);
  // The cap counts first messages done on the founder's date (Asia/Kolkata). A draft and a failed send do not count.
  const row = (i: number, state: string, payload: Record<string, unknown>, when: Date = NOW) =>
    sql()`INSERT INTO brain_events (project_id, type, idempotency_key, state, source, channel, payload, created_at) VALUES (${p.id}, 'send', ${'cap-' + i}, ${state}, 'trusted', 'x_dm', ${sql().json({ ...payload, ...(state === 'done' ? { done_at: when.toISOString() } : {}) } as never)}, ${at(-3 * DAY)})`;
  for (let i = 0; i < 23; i++) await row(i, 'done', { recipient: `buyer-${i}`, kind: 'first' });
  await row(100, 'failed', { recipient: 'buyer-f', kind: 'first' });
  await row(103, 'intended', { recipient: 'buyer-d', kind: 'first' });
  // 12:00 UTC is 17:30 in Kolkata. 16 hours earlier is 01:30 the same date there, though the UTC date before; 18 hours earlier is the date before.
  await row(101, 'done', { recipient: 'buyer-y', kind: 'first' }, at(-16 * HOUR));
  await row(104, 'done', { recipient: 'buyer-z', kind: 'first' }, at(-18 * HOUR));
  await row(102, 'done', { recipient: 'buyer-0', kind: 'follow_up' });
  assert.equal((await facts('new-1')).firstToday, 24);
  assert.equal(sendProblem({ recipient: 'new-1', kind: 'first' }, await facts('new-1')), null);
  await row(24, 'done', { recipient: 'buyer-24', kind: 'follow_up', counts_as_first: true });
  assert.equal(FIRST_SENDS_PER_DAY, 25);
  assert.equal(sendProblem({ recipient: 'new-2', kind: 'first' }, await facts('new-2')), DAY_LIMIT);
  // A follow-up to a person never sent to counts as a first message; to a person already sent to it does not.
  assert.equal(sendProblem({ recipient: 'new-2', kind: 'follow_up' }, await facts('new-2', 'follow_up')), DAY_LIMIT);
  assert.deepEqual([(await facts('buyer-1', 'follow_up')).sentBefore, sendProblem({ recipient: 'buyer-1', kind: 'follow_up' }, await facts('buyer-1', 'follow_up'))], [true, null]);
  assert.equal(sendProblem({ recipient: 'buyer-f', kind: 'reply' }, await facts('buyer-f', 'reply')), DAY_LIMIT);
});

test('the pure rules: people, prepare, basis and the send checks in order', () => {
  assert.equal(person('  @Ada_L '), 'ada_l');
  assert.equal(person('@@x'), 'x');
  assert.equal(person('https://twitter.com/Ada/'), 'ada');
  for (const bad of ['', '  ', '@', 7, null, undefined, 'x'.repeat(201)]) assert.equal(person(bad), '', JSON.stringify(bad));

  const ev = (type: string, more: Record<string, unknown> = {}) => ({ type, state: 'done' as const, source: 'trusted' as const, payload: {}, ...more });
  assert.deepEqual(prepare(ev('anything', { payload: { a: 1 } })), { ok: true, payload: { a: 1 } });
  assert.deepEqual(prepare(ev('send', { source: 'untrusted' })), { ok: false, reason: UNTRUSTED_APPROVAL });
  // A send that is done or failed is not checked again: its intent was.
  assert.deepEqual(prepare(ev('send', { state: 'failed' })), { ok: true, payload: {} });
  // A prepared send: the person in compare form, the kind defaulted, a null field dropped, no template asked.
  assert.deepEqual(prepare(ev('send', { state: 'intended', channel: 'x_dm', payload: { recipient: '@Ada', kind: null, note: null } })), { ok: true, payload: { recipient: 'ada', kind: 'first' } });
  for (const channel of CHANNELS) assert.equal(prepare(ev('send', { state: 'intended', channel, payload: { recipient: 'ada' } })).ok, true, channel);
  // template_approved is no longer a rule: it is a plain record.
  assert.deepEqual(prepare(ev('template_approved', { payload: { template: 'dm' } })), { ok: true, payload: { template: 'dm' } });
  assert.equal(APPROVAL_TYPES.includes('template_approved'), false);

  const now = NOW;
  const row = (over: Record<string, unknown> = {}) => ({ type: 'founder_yes', source: 'trusted', gate: 'post', created_at: at(-DAY), ...over });
  assert.equal(basisProblem('post', '5', row(), now), null);
  assert.equal(basisProblem('post', '5', row({ created_at: at(-7 * DAY) }), now), null);
  assert.match(basisProblem('post', '5', row({ created_at: at(-7 * DAY - 1) }), now)!, /older than 7 days/);
  assert.match(basisProblem('post', '5', row({ source: 'untrusted' }), now)!, /trusted founder_yes/);
  assert.match(basisProblem('post', '5', row({ type: 'gate_asked' }), now)!, /trusted founder_yes/);
  assert.match(basisProblem('refund_request', undefined, null, now)!, /refund_request needs basis/);
  assert.deepEqual([needsBasis({ type: 'deploy', state: 'intended' }), needsBasis({ type: 'post', state: 'intended' }), needsBasis({ type: 'refund_request', state: 'intended' }), needsBasis({ type: 'post', state: 'done' })], [false, true, true, false]);

  const facts: SendFacts = { legalReviewed: true, mark: 'go', firstToday: 0, sentBefore: true };
  const payload = { recipient: 'ada', kind: 'first' };
  assert.equal(sendProblem(payload, facts), null);
  assert.equal(sendProblem(payload, { ...facts, mark: null }), null);
  // Each refusal names one check; legal comes first, then the skip mark, then the day's limit.
  assert.equal(sendProblem(payload, { ...facts, legalReviewed: false, mark: 'skip', firstToday: 99 }), NO_LEGAL_REVIEW);
  assert.equal(sendProblem(payload, { ...facts, mark: 'skip', firstToday: 99 }), MARKED_SKIP);
  assert.equal(sendProblem(payload, { ...facts, firstToday: 25 }), DAY_LIMIT);
  assert.equal(sendProblem({ ...payload, kind: 'reply' }, { ...facts, firstToday: 25 }), null);
  assert.equal(sendProblem({ ...payload, kind: 'reply' }, { ...facts, firstToday: 25, sentBefore: false }), DAY_LIMIT);
  assert.deepEqual([countsAsFirst({ kind: 'first' }, { sentBefore: true }), countsAsFirst({ kind: 'reply' }, { sentBefore: true }), countsAsFirst({ kind: 'reply' }, { sentBefore: false })], [true, false, true]);
  for (const reason of [UNTRUSTED_APPROVAL, NO_LEGAL_REVIEW, MARKED_SKIP, SEND_NEEDS_BATCH, DAY_LIMIT, NO_CHANNEL, NO_PRIVACY_REVIEW]) {
    assert.ok(reason.length <= 160 && !/[—–]/.test(reason) && !/\b(prevents?|blocks?|blocked)\b/i.test(reason), reason);
  }
});
