/**
 * Brain v2.3: the sales kit. One rule: no first message before the one-pager and the website each have a link. While
 * one is missing its order is issued every day before Sell and the brief says what is missing. The deck and the
 * contract are asked for next, one a day, and hold nothing. Replies are never cut for kit work.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { BUDGETS } from './budget';
import { day, type DayReply } from './day';
import { BAD_LINK, KIT, KIT_NEXT, LINK_USED, MATERIAL_STATE, NO_KIT, kitLine, kitMissing } from './materials';
import { NO_RECORD } from './record';
import { NO_SELL_ORDER, report, type ReportReply } from './report';
import { LONG_RECORD, SAMPLE_NOW, SAMPLE_OFFER, SAMPLES, kitLinks, seedApproved, seedDay, seedEvent, seedKitDay, seedMoney, seedPerson, seedProject, type Seeded } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
const HOUR = 3_600_000;
const on = (days: number, hours = 0): Date => new Date(SAMPLE_NOW.getTime() + days * 24 * HOUR + hours * HOUR);
const serve = async (p: Seeded, now: Date = SAMPLE_NOW, usage = 10): Promise<DayReply> => {
  const r = await day({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, usage_pct: usage });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as DayReply;
};
const tell = async (p: Seeded, args: Record<string, unknown>, now: Date = on(0, 1)): Promise<ReportReply> => {
  const r = await report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
};
/** A project ready to sell with approved people waiting and `materials` kept. */
async function ready(materials: Record<string, unknown> = {}, stage: 'validate' | 'sell' = 'validate'): Promise<Seeded> {
  const p = await seedProject(stage, { ...SAMPLE_OFFER, materials });
  await seedEvent(p, 'legal_review_logged', {}, { at: on(-13) });
  await seedMoney(p, 'verified_test', 4900, { at: on(-14) });
  await seedApproved(p, 3);
  return p;
}
const link = (kind: string) => ({ url: `https://example.com/${kind}`, host: 'example.com', on: '2026-12-10', said: '2026-12-10' });
const material = (p: Seeded, kind: string, more: Record<string, unknown> = {}) => ({ type: 'material', payload: { kind, url: `https://example.com/${p.slug}/${kind}` }, ...more });
const materials = (d: DayReply) => ids(d).filter((id) => id.startsWith('material-'));
const keptLinks = async (p: Seeded) => (await sql()`SELECT materials FROM brain_projects WHERE id = ${p.id}`)[0].materials as Record<string, { url: string; said: string }>;
const first = (key: string, who = 'person_0') => ({ key, person: who, channel: 'x_dm', kind: 'first' });
const ids = (d: DayReply) => (d.orders ?? []).map((o) => o.id);

test('the kit is the one-pager and the website; the deck and the contract come next; the line names what is missing', () => {
  assert.deepEqual([[...KIT], [...KIT_NEXT]], [['one_pager', 'website'], ['deck', 'contract']]);
  assert.deepEqual(kitMissing({ one_pager: link('one_pager'), deck: link('deck') }), ['website']);
  assert.deepEqual(kitMissing(null), [...KIT]);
  assert.equal(kitLine([...KIT]), 'No outreach yet: the one-pager and the page are not ready.');
  assert.equal(kitLine(['website']), 'No outreach yet: the page is not ready.');
  assert.equal(kitLine([]), undefined);
});

test('no first message before the kit is complete: the missing kinds are ordered before Sell, the brief says so, a first draft is refused', { skip }, async () => {
  const p = await ready();
  const d = await serve(p);
  assert.deepEqual(ids(d), ['material-one_pager', 'material-website', 'sell-replies', 'sell-people', 'content-post']);
  assert.equal(d.brief!.kit, 'No outreach yet: the one-pager and the page are not ready.');
  // The offer is on the reply once. A kit order carries none of it.
  assert.deepEqual(d.offer, { promise: SAMPLE_OFFER.promise, price: '49.00 usd, once', pay: SAMPLE_OFFER.payment_link_url, terms: `https://earnkit.com/t/${p.slug}` });
  assert.deepEqual(d.orders!.find((o) => o.id === 'material-website'), {
    id: 'material-website', lane: 'materials', role: 'cto',
    goal: 'Make the website: one page that says the offer and links to the payment page.',
    done: 'Report its link as the event material, kind website.',
  });
  assert.equal(JSON.stringify(d.orders).includes(SAMPLE_OFFER.promise), false);
  const early = await tell(p, { drafts: [first('k1')] });
  assert.deepEqual(early.rejected, [{ in: 'drafts', at: [0], reason: NO_KIT }]);
  // One link is not two: the gate stays, and only the missing kind is ordered the next day.
  await tell(p, { events: [material(p, 'one_pager')] }, on(0, 2));
  assert.equal((await tell(p, { drafts: [first('k2')] }, on(0, 3))).rejected![0].reason, NO_KIT);
  const d2 = await serve(p, on(1));
  assert.deepEqual([materials(d2), ids(d2).includes('sell-first'), d2.brief!.kit], [['material-website'], false, 'No outreach yet: the page is not ready.']);
  // A done result with no link changes nothing: the order is back the next day, with no wait.
  await tell(p, { results: [{ order: 'material-website', outcome: 'done' }] }, on(1, 1));
  assert.deepEqual(materials(await serve(p, on(2))), ['material-website']);
  // The second link: the day made before it issued no first-message order, so the draft waits for the next date.
  await tell(p, { events: [material(p, 'website')] }, on(2, 1));
  assert.equal((await tell(p, { drafts: [first('k3')] }, on(2, 2))).rejected![0].reason, NO_SELL_ORDER);
  // The kit is complete: first messages are ordered. The deck is asked for next, then the contract, one a day, and neither holds a message.
  const d3 = await serve(p, on(3));
  assert.deepEqual([ids(d3).includes('sell-first'), d3.brief!.kit, materials(d3), Object.keys(d3.links!)], [true, undefined, ['material-deck'], [...KIT]]);
  assert.deepEqual((await tell(p, { drafts: [first('k4')], events: [material(p, 'deck')] }, on(3, 1))).stored, { drafts: 1 });
  assert.deepEqual(materials(await serve(p, on(4))), ['material-contract']);
  assert.deepEqual(d3.orders!.find((o) => o.id === 'material-deck')!.role, 'growth');
});

test('follow-ups and replies to people already written to are not gated by the kit', { skip }, async () => {
  const p = await ready({}, 'sell');
  await seedPerson(p, 'old_friend', { status: 'replied', sentDaysAgo: 5 });
  await sql()`UPDATE brain_people SET replied_call = 'seeded' WHERE project_id = ${p.id} AND person = 'old_friend'`;
  await serve(p);
  assert.deepEqual((await tell(p, { drafts: [{ key: 'r1', person: 'old_friend', channel: 'x_dm', kind: 'reply' }, first('f1')] })).rejected, [{ in: 'drafts', at: [1], reason: NO_KIT }]);
});

// Independent review, fix 3: replies are never starved by kit work.
test('tight usage with an open kit: the kit is kept before the order for more people, and the reply orders are cut last of all', { skip }, async () => {
  const open = async () => {
    const p = await ready({}, 'sell');
    await seedPerson(p, 'old_friend', { status: 'replied', sentDaysAgo: 5 });
    await sql()`UPDATE brain_people SET replied_call = 'seeded' WHERE project_id = ${p.id} AND person = 'old_friend'`;
    return p;
  };
  // 2026-12-16: 5 days left, share 75. At 10 everything; at 60 (3 a day) replies and the kit; at 74 replies alone.
  const full = await serve(await open(), SAMPLE_NOW, 10);
  assert.deepEqual([materials(full).length, ids(full).includes('sell-replies'), ids(full).includes('sell-people'), full.held], [2, true, true, undefined]);
  const some = await serve(await open(), SAMPLE_NOW, 60);
  assert.deepEqual([materials(some).length, ids(some).includes('sell-replies'), ids(some).includes('sell-people')], [2, true, false]);
  // The order for more people is cut and Sell is not named as held: its replies are still today's work.
  assert.equal((some.held ?? []).some((h) => h.lane === 'sell' || h.lane === 'materials'), false);
  const tight = await serve(await open(), SAMPLE_NOW, 74);
  assert.deepEqual([[...new Set(tight.orders!.map((o) => o.lane))], ids(tight).includes('sell-replies'), tight.held!.filter((h) => h.lane === 'materials' || h.lane === 'sell')], [['sell'], true, [{ lane: 'materials', why: 'The usage budget is tight today.' }]]);
});

test('room: the longest record, people waiting and the kit orders fit one reply', { skip }, async () => {
  const text = (await SAMPLES.kit_day!())[0];
  const full = JSON.parse(text) as DayReply;
  assert.ok(text.length <= BUDGETS.day.chars, String(text.length));
  assert.deepEqual([materials(full).length, ids(full).includes('sell-first'), (full.held ?? []).some((h) => h.lane === 'materials'), full.record], [2, false, false, LONG_RECORD]);
});

test('the operator records a kit link in the database with the one line of the ledger, and the gate opens', { skip }, async () => {
  const p = await seedKitDay();
  for (const kind of KIT) {
    await sql().unsafe(`UPDATE brain_projects SET materials = materials || jsonb_build_object('${kind}', jsonb_build_object('url', 'https://example.com/${p.slug}/${kind}', 'host', 'example.com', 'on', to_char(now(), 'YYYY-MM-DD'), 'said', '')) WHERE slug = '${p.slug}'`);
  }
  const d = await serve(p);
  assert.deepEqual([ids(d).includes('sell-first'), d.brief!.kit, d.brief!.materials_new!.map((m) => m.kind), Object.keys(d.links!)], [true, undefined, [...KIT], [...KIT]]);
});

// Independent review, fix 7.
test('one link, one material: not two kinds, no state but done; a link another founder holds is taken; a changed or refused replacement is named to the founder again', { skip }, async () => {
  const p = await ready();
  const other = await ready(kitLinks(false, 'theirs-' + Math.random().toString(36).slice(2)));
  const theirs = (await keptLinks(other)).website.url;
  await serve(p);
  const same = `https://example.com/${p.slug}/one`;
  const r = await tell(p, { events: [
    { type: 'material', payload: { kind: 'one_pager', url: same } },
    { type: 'material', payload: { kind: 'website', url: same } },
    material(p, 'website', { state: 'failed' }),
    material(p, 'website', { state: 'intended' }),
  ], drafts: [first('k1')] });
  assert.deepEqual(r.events!.map((e) => e.reason ?? e.result), ['stored', LINK_USED, MATERIAL_STATE, MATERIAL_STATE]);
  assert.deepEqual([Object.keys(await keptLinks(p)), r.rejected![0].reason], [['one_pager'], NO_KIT]);
  // The refusal speaks of this project alone. What another founder holds is never read: the same link is taken
  // here too, so no answer tells one founder what another keeps, and no founder can block another's link.
  assert.equal(/project|founder|someone|else/i.test(LINK_USED), false);
  const shared = await tell(p, { events: [{ type: 'material', payload: { kind: 'deck', url: theirs } }] }, on(0, 1.5));
  assert.deepEqual([shared.events![0].result, (await keptLinks(p)).deck.url, (await keptLinks(other)).website.url], ['stored', theirs, theirs]);
  // The kit completes with a link of its own. The brief names both links once.
  await tell(p, { events: [material(p, 'website')] }, on(0, 2));
  const d1 = await serve(p, on(1));
  assert.deepEqual([d1.brief!.materials_new!.map((m) => m.kind), d1.brief!.kit], [['one_pager', 'website', 'deck'], undefined]);
  assert.equal((await serve(p, on(2))).brief!.materials_new, undefined);
  // A refused link sent in place of a kept one: the kept link stays, the gate stays open, and the brief names it again.
  const bad = await tell(p, { events: [{ type: 'material', payload: { kind: 'website', url: 'http://evil.example/x' } }] }, on(2, 1));
  assert.deepEqual([bad.events![0].reason, (await keptLinks(p)).website.url], [BAD_LINK, `https://example.com/${p.slug}/website`]);
  const d3 = await serve(p, on(3));
  assert.deepEqual([d3.brief!.materials_new!.map((m) => m.kind), d3.brief!.kit, ids(d3).includes('sell-first')], [['website'], undefined, true]);
  // A changed link replaces the old one and is named again.
  await tell(p, { events: [{ type: 'material', payload: { kind: 'website', url: `https://example.com/${p.slug}/new` } }] }, on(3, 1));
  const d4 = await serve(p, on(4));
  assert.deepEqual([d4.brief!.materials_new!.map((m) => m.kind), d4.links!.website], [['website'], `https://example.com/${p.slug}/new`]);
});

// Independent review, fix 5: a first message drafted under v2.2 is not recorded as sent while the record or the kit is missing.
test('a batch tap refuses sent for a first message while there is no record or the kit is open; a skip and a reply are taken', { skip }, async () => {
  for (const [state, why] of [[{ record: {} }, NO_RECORD], [{ materials: {} }, NO_KIT]] as const) {
    const p = await seedProject('sell', { ...SAMPLE_OFFER, first_send_at: on(-5), ...state });
    await seedEvent(p, 'legal_review_logged', {}, { at: on(-13) });
    await seedMoney(p, 'verified_test', 4900, { at: on(-14) });
    await seedApproved(p, 2);
    await seedPerson(p, 'old_friend', { status: 'replied', sentDaysAgo: 5 });
    await seedDay(p, '2026-12-15', { drafts: 3, closed: false, orders: [{ id: 'sell-first', lane: 'sell', role: 'growth', max: 3 }, { id: 'sell-replies', lane: 'sell', role: 'chief' }] });
    for (const [key, who, kind] of [['old-1', 'person_0', 'first'], ['old-2', 'person_1', 'first'], ['old-r', 'old_friend', 'reply']]) await seedEvent(p, 'send', { recipient: who, kind, day: '2026-12-15' }, { state: 'intended', key, channel: 'x_dm' });
    await sql()`UPDATE brain_people SET status = 'drafted', drafted_at = now() WHERE project_id = ${p.id} AND person IN ('person_0', 'person_1')`;
    await serve(p);
    const t = await tell(p, { taps: [{ gate: 'batch', quote: 'Sent.', sent: ['old-1', 'old-r'], skipped: ['old-2'] }] });
    assert.deepEqual(t.rejected, [{ in: 'taps', at: [0], reason: why, keys: ['old-1'] }], JSON.stringify(t));
    const rows = await sql()`SELECT idempotency_key AS key, state FROM brain_events WHERE project_id = ${p.id} AND type = 'send' ORDER BY idempotency_key`;
    assert.deepEqual(rows.map((r) => `${r.key}:${r.state}`), ['old-1:intended', 'old-2:failed', 'old-r:done'], String(why));
    const [person] = await sql()`SELECT sent_at FROM brain_people WHERE project_id = ${p.id} AND person = 'person_0'`;
    assert.equal(person.sent_at, null);
  }
});
