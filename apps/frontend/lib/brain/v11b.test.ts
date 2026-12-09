/**
 * Brain v1.1, second batch: the loop breakers an audit of the real loop found (A to K in the ledger).
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { FAILED_WAIT_MS, checkin, dueAt, notDoneLine, waitAfter, type CheckinReply, type CheckinRefusal } from './checkin';
import { MARKED_SKIP, MARKED_WARM, NO_MARK, NO_PAYMENT_WARNING, NO_PICKED_IDEA, fewPaymentsWarning, helpersMissingReason, sendProblem, stageProblem, type SendFacts } from './guards';
import { OFFICIAL_TEXT_LINE, readOffer } from './offer';
import { type Role, type Stage } from './playbook';
import { IDEA_MAX, IDEA_NOT_STORED, IDEA_TOO_LONG_LINE, newPaymentTag, noLiveLine } from './projects';
import { report, type ReportReply } from './report';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

const NOW = new Date('2026-12-09T12:00:00Z');
const HOUR = 3_600_000;
const MIN = 60_000;
const at = (ms: number): Date => new Date(NOW.getTime() + ms);
let n = 0;
const founder = async (): Promise<{ id: number; githubId: number }> => {
  n++;
  const githubId = 920000 + n;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${githubId}, ${'brain-v11b-' + n}) RETURNING id`;
  return { id: b.id as number, githubId };
};
type Seeded = { builderId: number; githubId: number; id: string; slug: string };
async function seed(stage: Stage, over: { builder?: { id: number; githubId: number }; idea?: string | null } = {}): Promise<Seeded> {
  const b = over.builder ?? (await founder());
  n++;
  const slug = `v11b-${stage}-${n}`;
  const [p] = await sql()`
    INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at, idea_raw, flags)
    VALUES (${b.id}, ${slug}, ${newPaymentTag()}, ${stage}, ${at(-HOUR)}, ${over.idea === undefined ? 'an idea' : over.idea}, ${sql().json({ intake_kind: 'narrow' } as never)}) RETURNING id`;
  return { builderId: b.id, githubId: b.githubId, id: p.id as string, slug };
}
const call = (builderId: number, args: Record<string, unknown>, now: Date = NOW) => checkin({ builderId, installationId: 1, now }, args);
const check = async (p: Seeded, role: Role, now: Date = NOW): Promise<CheckinReply> => {
  const r = await call(p.builderId, { role, project: p.slug }, now);
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as CheckinReply;
};
const send = async (p: Seeded, args: Record<string, unknown>, now: Date = NOW): Promise<ReportReply> => {
  const r = await report({ builderId: p.builderId, installationId: 1, now }, { role: 'chief', project: p.slug, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
};
const one = async (p: Seeded, event: Record<string, unknown>, now: Date = NOW) => (await send(p, { events: [event] }, now)).events[0];
const yes = (gate: string) => ({ type: 'founder_yes', payload: { gate, quote: 'yes' } });
const row = async (p: Seeded) => (await sql()`SELECT * FROM brain_projects WHERE id = ${p.id}`)[0];

// ---- A ----

test('v1.1 A: an owner account may name EarnKit in its offer; Stripe and PayPal stay refused for everyone', { skip }, async () => {
  assert.equal(readOffer({ product_name: 'EarnKit' }).ok, false);
  assert.deepEqual(readOffer({ product_name: 'EarnKit', promise: 'EarnKit finds the grants you fit.' }, { owner: true }), { ok: true, fields: { product_name: 'EarnKit', promise: 'EarnKit finds the grants you fit.' } });
  for (const text of ['Stripe helper', 'Pay once by Stripe', 'PayPal tools', 'EarnKit Login'])
    assert.equal(readOffer({ product_name: text }, { owner: true }).ok, false, text);
  const owner = await seed('validate');
  const other = await seed('validate');
  const before = process.env.EARNKIT_OWNER_GITHUB_IDS;
  process.env.EARNKIT_OWNER_GITHUB_IDS = String(owner.githubId);
  try {
    for (const p of [owner, other]) await one(p, yes('first_offer'));
    const offer = { type: 'offer_set', payload: { product_name: 'EarnKit', promise: 'EarnKit finds the grants you fit.' } };
    assert.equal((await one(owner, offer)).result, 'stored');
    assert.equal((await row(owner)).product_name, 'EarnKit');
    const refused = await one(other, offer);
    assert.deepEqual([refused.result, refused.reason], ['rejected', `payload.product_name: ${OFFICIAL_TEXT_LINE}`]);
    assert.equal((await one(owner, { type: 'offer_set', payload: { promise: 'Pay once by Stripe' } })).result, 'rejected');
  } finally {
    if (before === undefined) delete process.env.EARNKIT_OWNER_GITHUB_IDS;
    else process.env.EARNKIT_OWNER_GITHUB_IDS = before;
  }
});

// ---- B, F ----

test('v1.1 B: an idea over the limit is refused with a line that says the limit', { skip }, async () => {
  const b = await founder();
  const r = (await call(b.id, { role: 'chief', idea: 'x'.repeat(IDEA_MAX + 1) })) as CheckinRefusal;
  assert.deepEqual([r.reason, r.show_to_builder], ['bad_input', IDEA_TOO_LONG_LINE]);
  assert.match(IDEA_TOO_LONG_LINE, /at most 4000 characters\. Shorten it or send a summary\.$/);
  assert.ok(IDEA_TOO_LONG_LINE.length <= 80);
  assert.equal(((await call(b.id, { role: 'chief', idea: 'x'.repeat(IDEA_MAX) })) as CheckinReply).created, true);
});

test('v1.1 F: a new idea beside a running project is not stored, and the reply says so and how to start another', { skip }, async () => {
  const b = await founder();
  const first = (await call(b.id, { role: 'chief', idea: 'First idea' })) as CheckinReply;
  assert.equal(first.created, true);
  assert.equal((first.agent_note ?? '').includes(IDEA_NOT_STORED), false);
  // The same idea again is a retry: no line.
  assert.equal((((await call(b.id, { role: 'chief', idea: 'First idea' })) as CheckinReply).agent_note ?? '').includes(IDEA_NOT_STORED), false);
  const second = (await call(b.id, { role: 'chief', idea: 'A second idea' })) as CheckinReply;
  assert.equal(second.project.slug, first.project.slug);
  assert.ok(second.agent_note!.endsWith(IDEA_NOT_STORED), second.agent_note);
  assert.match(IDEA_NOT_STORED, /not stored.*new_project true/);
  assert.equal((await sql()`SELECT idea_raw FROM brain_projects WHERE builder_id = ${b.id}`).map((r) => r.idea_raw).join(), 'First idea');
  const third = (await call(b.id, { role: 'chief', idea: 'A second idea', new_project: true })) as CheckinReply;
  assert.deepEqual([third.created, third.project.slug !== first.project.slug], [true, true]);
});

test('v1.1 F: the idea the founder picked in discover is stored when the project moves to intake', { skip }, async () => {
  const p = await seed('discover', { idea: null });
  await one(p, yes('discover>intake'));
  for (const payload of [{ to: 'intake' }, { to: 'intake', idea: '  ' }, { to: 'intake', idea: 'x'.repeat(IDEA_MAX + 1) }])
    assert.deepEqual([(await one(p, { type: 'stage_change', payload })).reason], [NO_PICKED_IDEA]);
  assert.equal((await row(p)).stage, 'discover');
  assert.equal((await one(p, { type: 'stage_change', payload: { to: 'intake', idea: ' Invoices for plumbers ' } })).result, 'stored');
  const r = await row(p);
  assert.deepEqual([r.stage, r.idea_raw], ['intake', 'Invoices for plumbers']);
  assert.equal(stageProblem({ stage: 'discover', sensitive_data: false }, 'intake', { yes: true, privacyReviewed: false, idea: 'x' }), null);
});

// ---- C, G, D ----

const RUN = { id: '1', step_id: 'a', step_ids: null, status: 'failed', outcome: 'failed', started_at: NOW, finished_at: NOW, created_at: NOW };
const STEPS = [
  { id: 'a', cadence: 'once' as const, text: 'A', file: 'x.md' },
  { id: 'b', cadence: 'once' as const, text: 'B', file: 'x.md' },
  { id: 'd', cadence: 'daily' as const, text: 'D', file: 'x.md' },
];

test('v1.1 G and D, pure: a failed step waits 1 hour, doubled each time, at most 20 hours; dueAt gives the real time', () => {
  assert.deepEqual(waitAfter([]), { until: 0, blocked: false });
  assert.equal(waitAfter([RUN]).until, NOW.getTime() + FAILED_WAIT_MS);
  const streak = (k: number) => Array.from({ length: k }, (_, i) => ({ ...RUN, id: String(k - i), finished_at: at(-i * MIN) }));
  assert.deepEqual([2, 3, 5, 6, 9].map((k) => (waitAfter(streak(k)).until - NOW.getTime()) / HOUR), [2, 4, 16, 20, 20]);
  // A done run between two failures starts the count again; a blocked one waits 20 hours and is listed.
  assert.equal(waitAfter([RUN, { ...RUN, id: '0', status: 'done', outcome: 'done' }, { ...RUN, id: '-1' }]).until, NOW.getTime() + HOUR);
  assert.deepEqual(waitAfter([{ ...RUN, outcome: 'blocked' }]), { until: NOW.getTime() + 20 * HOUR, blocked: true });
  const entered = at(-HOUR);
  // The failed step waits; the routine behind it is done; the next thing served is the step again, in 1 hour less 30 minutes.
  const routine = { ...RUN, id: '2', step_id: 'routine', step_ids: ['d'], status: 'done', outcome: 'done', started_at: at(10 * MIN), finished_at: at(20 * MIN), created_at: at(10 * MIN) };
  assert.deepEqual(dueAt(STEPS, [routine, RUN], entered, at(30 * MIN), false), at(HOUR));
  // Nothing will come due: every step done once and no repeating step.
  assert.equal(dueAt(STEPS.slice(0, 1), [{ ...RUN, status: 'done', outcome: 'done' }], entered, at(MIN), false), null);
  // A routine done: 20 hours from its start.
  assert.deepEqual(dueAt(STEPS.slice(2), [routine], entered, at(HOUR), false), at(10 * MIN + 20 * HOUR));
});

test('v1.1 C: a done report on a run reported blocked is accepted, clears the block and serves the next step at once', { skip }, async () => {
  const p = await seed('validate');
  const c = await check(p, 'chief');
  const blocked = await send(p, { run_id: c.run_id, outcome: 'blocked' }, at(MIN));
  assert.equal(blocked.outcome, 'blocked');
  // Before v1.1 this answered already_reported and the step waited 20 hours.
  const done = await send(p, { run_id: c.run_id, outcome: 'done', cost: { usd: 1 } }, at(3 * MIN));
  assert.deepEqual([done.outcome, 'already_reported' in done, done.more_now], ['done', false, true]);
  const [run] = await sql()`SELECT status, outcome, cost FROM brain_runs WHERE id = ${c.run_id}`;
  assert.deepEqual([run.status, run.outcome, run.cost], ['done', 'done', { usd: 1 }]);
  const next = await check(p, 'chief', at(5 * MIN));
  assert.deepEqual([next.blocked, next.step_id !== c.step_id && next.step_id !== 'routine'], [[], true]);
  // While a step is blocked it is listed and the routine is served in its place; a failed report clears the block too.
  const q = await seed('validate');
  const first = await check(q, 'chief');
  await send(q, { run_id: first.run_id, outcome: 'blocked' }, at(MIN));
  const waiting = await check(q, 'chief', at(2 * MIN));
  assert.deepEqual([waiting.blocked, waiting.step_id], [[first.step_id], 'routine']);
  assert.equal((await send(q, { run_id: first.run_id, outcome: 'failed' }, at(3 * MIN))).outcome, 'failed');
  await send(q, { run_id: waiting.run_id, outcome: 'done' }, at(4 * MIN));
  assert.deepEqual((await check(q, 'chief', at(5 * MIN))).blocked, []);
  // A second done on it is a repeat, as ever; blocked after done changes nothing.
  assert.equal((await send(p, { run_id: c.run_id, outcome: 'done' }, at(6 * MIN))).already_reported, true);
  assert.equal((await send(p, { run_id: c.run_id, outcome: 'blocked' }, at(7 * MIN))).outcome, 'done');
});

test('v1.1 G and D: a failed once step is served again after 1 hour, and a nothing-due reply gives the real time', { skip }, async () => {
  const p = await seed('intake');
  const c = await check(p, 'cto');
  assert.equal(c.step_id, 'intake-cto-delivery-paragraph');
  const failed = await send(p, { role: 'cto', run_id: c.run_id, outcome: 'failed' }, at(MIN));
  assert.deepEqual([failed.next_due, 'more_now' in failed], [at(MIN + HOUR).toISOString(), false]);
  const soon = await check(p, 'cto', at(31 * MIN));
  assert.deepEqual([soon.nothing_due, soon.next_due, soon.blocked], [true, at(MIN + HOUR).toISOString(), []]);
  const again = await check(p, 'cto', at(MIN + HOUR));
  assert.deepEqual([again.step_id, again.already_running], ['intake-cto-delivery-paragraph', false]);
  // A second failure in a row waits 2 hours.
  const twice = await send(p, { role: 'cto', run_id: again.run_id, outcome: 'failed' }, at(2 * HOUR));
  assert.equal(twice.next_due, at(4 * HOUR).toISOString());
});

// ---- E ----

test('v1.1 E: any stage moves to killed on the founder yes; the closing step is done once; then a new project starts as normal', { skip }, async () => {
  for (const stage of ['discover', 'intake', 'build', 'sell'] as Stage[]) {
    const p = await seed(stage);
    assert.match((await one(p, { type: 'stage_change', payload: { to: 'killed' } })).reason ?? '', new RegExp(`no founder_yes for the gate "${stage}>killed"`));
    await one(p, yes(`${stage}>killed`));
    assert.equal((await one(p, { type: 'stage_change', payload: { to: 'killed' } })).result, 'stored', stage);
    assert.equal((await row(p)).stage, 'killed');
  }
  const p = await seed('sell');
  await one(p, yes('sell>killed'));
  await one(p, { type: 'stage_change', payload: { to: 'killed' } });
  const closing = await check(p, 'chief', at(MIN));
  assert.deepEqual([closing.step_id, closing.step_ids], ['killed-chief-next-offer', null]);
  await send(p, { run_id: closing.run_id, outcome: 'done' }, at(2 * MIN));
  for (const later of [3 * MIN, 30 * HOUR, 10 * 24 * HOUR]) assert.equal((await check(p, 'chief', at(later))).nothing_due, true, String(later));
  // The founder's only project is stopped: no name gets the start-one answer, and an idea starts a new project.
  const none = (await call(p.builderId, { role: 'chief' }, at(HOUR))) as CheckinRefusal;
  assert.deepEqual([none.reason, none.show_to_builder, none.slugs], ['no_project', noLiveLine([p.slug]), [p.slug]]);
  const fresh = (await call(p.builderId, { role: 'chief', idea: 'A new idea' }, at(HOUR))) as CheckinReply;
  assert.deepEqual([fresh.created, fresh.project.stage], [true, 'intake']);
});

// ---- H, I ----

test('v1.1 H and I: the Chief sees which roles have a once step not done, and intake cannot end before they have', { skip }, async () => {
  const p = await seed('intake');
  const chief = await check(p, 'chief');
  assert.equal(chief.not_done, notDoneLine(['researcher', 'cto', 'growth']));
  assert.ok(chief.not_done!.length <= 90);
  assert.equal('not_done' in (await check(p, 'growth')), false);
  await one(p, yes('intake>validate'));
  const refused = await one(p, { type: 'stage_change', payload: { to: 'validate' } });
  assert.equal(refused.reason, helpersMissingReason(['intake-researcher-demand (researcher)', 'intake-cto-delivery-paragraph (cto)', 'intake-growth-count (growth)']));
  // Each helper is served its step while the Chief is still in intake, even with usage at the stop.
  await sql()`INSERT INTO brain_runs (project_id, role, step_id, status, started_at, finished_at, created_at, cost) VALUES (${p.id}, 'chief', 'usage-fixture', 'done', ${at(-MIN)}, ${at(-MIN)}, ${at(-MIN)}, ${sql().json({ grok_pct_after: 90 } as never)})`;
  for (const [role, id] of [['researcher', 'intake-researcher-demand'], ['cto', 'intake-cto-delivery-paragraph']] as [Role, string][]) {
    const c = await check(p, role, at(MIN));
    assert.equal(c.step_id, id);
    await send(p, { role, run_id: c.run_id, outcome: 'done' }, at(2 * MIN));
  }
  assert.equal((await check(p, 'chief', at(3 * MIN))).not_done, notDoneLine(['growth']));
  assert.equal((await one(p, { type: 'stage_change', payload: { to: 'validate' } }, at(3 * MIN))).reason, helpersMissingReason(['intake-growth-count (growth)']));
  const g = await check(p, 'growth', at(3 * MIN));
  // Blocked is not done.
  await send(p, { role: 'growth', run_id: g.run_id, outcome: 'blocked' }, at(4 * MIN));
  assert.equal((await one(p, { type: 'stage_change', payload: { to: 'validate' } }, at(4 * MIN))).result, 'rejected');
  await send(p, { role: 'growth', run_id: g.run_id, outcome: 'done' }, at(5 * MIN));
  assert.equal('not_done' in (await check(p, 'chief', at(5 * MIN))), false);
  assert.equal((await one(p, { type: 'stage_change', payload: { to: 'validate' } }, at(6 * MIN))).result, 'stored');
});

// ---- J ----

test('v1.1 J: the exits stay the founder yes alone, with one warning line when the numbers are not there', { skip }, async () => {
  const paid = (p: Seeded, k: number) =>
    Promise.all(Array.from({ length: k }, (_, i) => sql()`INSERT INTO brain_money (project_id, stripe_object_id, kind, amount, currency, livemode, status, counts_as_proof) VALUES (${p.id}, ${`ch_${p.id}_${i}`}, 'payment', 4900, 'usd', true, 'verified', true)`));
  const v = await seed('validate');
  await one(v, yes('validate>build'));
  assert.equal((await send(v, { events: [{ type: 'stage_change', payload: { to: 'build' } }] })).show_to_builder, `The project is now in build. ${NO_PAYMENT_WARNING}`);
  const v2 = await seed('validate');
  await paid(v2, 1);
  await one(v2, yes('validate>build'));
  assert.equal((await send(v2, { events: [{ type: 'stage_change', payload: { to: 'build' } }] })).show_to_builder, 'The project is now in build.');
  const s = await seed('sell');
  await paid(s, 3);
  await one(s, yes('sell>deliver'));
  assert.equal((await send(s, { events: [{ type: 'stage_change', payload: { to: 'deliver' } }] })).show_to_builder, `The project is now in deliver. ${fewPaymentsWarning(3)}`);
  const s2 = await seed('sell');
  await paid(s2, 10);
  await one(s2, yes('sell>deliver'));
  assert.equal((await send(s2, { events: [{ type: 'stage_change', payload: { to: 'deliver' } }] })).show_to_builder, 'The project is now in deliver.');
  for (const line of [NO_PAYMENT_WARNING, fewPaymentsWarning(3)]) assert.ok(!line.includes('\n') && line.length <= 110, line);
});

// ---- K ----

test('v1.1 K: a reply goes to a person marked warm_intro who wrote in by an earlier report; nothing else changes', { skip }, async () => {
  const facts: SendFacts = { legalReviewed: true, mark: { mark: 'warm_intro', mutual: 'bo' }, introMark: null, templateApproved: true, firstToday: 0, sentBefore: false, wroteFirst: true };
  const reply = { recipient: 'ana', kind: 'reply' };
  assert.equal(sendProblem(reply, facts), null);
  // An inbound event alone opens nothing: a bot reports it. No mark is refused as before, and skip always.
  assert.equal(sendProblem(reply, { ...facts, mark: null }), NO_MARK);
  assert.equal(sendProblem(reply, { ...facts, mark: { mark: 'skip', mutual: null } }), MARKED_SKIP);
  assert.equal(sendProblem(reply, { ...facts, wroteFirst: false }), MARKED_WARM);
  assert.equal(sendProblem({ recipient: 'ana', kind: 'first' }, facts), MARKED_WARM);
  assert.equal(sendProblem({ recipient: 'ana', kind: 'follow_up' }, facts), MARKED_WARM);
  // The day's count rule is unchanged: a reply to a person never sent to still counts as a first message.
  assert.match(sendProblem(reply, { ...facts, firstToday: 25 }) ?? '', /25 first messages a day/);

  const p = await seed('validate');
  await one(p, { type: 'legal_review_logged', payload: {} }, at(-10 * MIN));
  await one(p, { type: 'template_approved', payload: { template: 'reply', version: 1 } }, at(-10 * MIN));
  const sendEvent = (recipient: string, key: string, kind = 'reply') => ({ type: 'send', idempotency_key: key, state: 'intended', channel: 'x_dm', payload: { recipient, template: 'reply', version: 1, kind } });
  const sendTo = (recipient: string, key: string, now: Date, kind = 'reply') => one(p, sendEvent(recipient, key, kind), now);
  // Untrusted inbound and no mark: refused, as before.
  assert.equal((await one(p, { type: 'inbound_dm', payload: { from: 'https://x.com/Ana', text: 'what does it cost?' } }, at(-5 * MIN))).result, 'stored');
  assert.equal((await sendTo('@Ana', 'k1', NOW)).reason, NO_MARK);
  // Marked warm_intro, nothing inbound: refused. Inbound in the same report as the send: refused.
  await one(p, { type: 'list_mark', payload: { recipient: 'cy', mark: 'warm_intro', mutual: 'dee' } }, at(-5 * MIN));
  assert.equal((await sendTo('cy', 'k2', NOW)).reason, MARKED_WARM);
  const same = await send(p, { events: [{ type: 'reply_received', payload: { sender: '@cy' } }, sendEvent('cy', 'k3')] }, at(MIN));
  assert.deepEqual(same.events.map((e) => [e.result, e.reason]), [['stored', undefined], ['rejected', MARKED_WARM]]);
  // Marked warm_intro and the inbound event came in an earlier report: allowed. A first message is not.
  assert.equal((await sendTo('cy', 'k4', at(2 * MIN))).result, 'stored');
  assert.equal((await sendTo('cy', 'k5', at(2 * MIN), 'first')).reason, MARKED_WARM);
  // Skip refuses, whatever came in.
  await one(p, { type: 'list_mark', payload: { recipient: 'cy', mark: 'skip' } }, at(3 * MIN));
  assert.equal((await sendTo('cy', 'k6', at(4 * MIN))).reason, MARKED_SKIP);
  // An event a bot calls trusted that only names a sender is not an inbound message.
  await one(p, { type: 'list_mark', payload: { recipient: 'eve', mark: 'warm_intro', mutual: 'dee' } }, at(3 * MIN));
  await one(p, { type: 'note', payload: { from: 'eve' } }, at(3 * MIN));
  assert.equal((await sendTo('eve', 'k7', at(4 * MIN))).reason, MARKED_WARM);
});
