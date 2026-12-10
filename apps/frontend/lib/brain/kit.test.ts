/**
 * Brain v2.3: the sales kit. One rule: no first message before the one-pager, the website, the deck and the contract
 * each have a link. While one is missing its order is issued every day before Sell, Materials is the last lane
 * dropped, and the brief says what is missing.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { BUDGETS } from './budget';
import { day, type DayReply } from './day';
import { KIT, NO_KIT, kitLine, kitMissing } from './materials';
import { NO_SELL_ORDER, report, type ReportReply } from './report';
import { LONG_RECORD, SAMPLE_NOW, SAMPLE_OFFER, SAMPLES, seedApproved, seedEvent, seedKitDay, seedMoney, seedPerson, seedProject, type Seeded } from './samples';
import { KIT_CUT_ORDER, sizeDay } from './usage';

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
const material = (kind: string) => ({ type: 'material', payload: { kind, url: `https://example.com/${kind}` } });
const first = (key: string, who = 'person_0') => ({ key, person: who, channel: 'x_dm', kind: 'first' });
const ids = (d: DayReply) => (d.orders ?? []).map((o) => o.id);

test('the kit is four kinds; the line names what is missing in plain words', () => {
  assert.deepEqual([...KIT], ['one_pager', 'website', 'deck', 'contract']);
  assert.deepEqual(kitMissing({ one_pager: link('one_pager'), deck: link('deck') }), ['website', 'contract']);
  assert.deepEqual(kitMissing(null), [...KIT]);
  assert.equal(kitLine(['one_pager', 'website']), 'No outreach yet: the one-pager and the page are not ready.');
  assert.equal(kitLine(['contract']), 'No outreach yet: the contract is not ready.');
  assert.equal(kitLine([...KIT]), 'No outreach yet: the one-pager, the page, the deck and the contract are not ready.');
  assert.equal(kitLine([]), undefined);
});

test('no first message before the kit is complete: the missing kinds are ordered before Sell, the brief says so, a first draft is refused', { skip }, async () => {
  const p = await ready();
  const d = await serve(p);
  assert.deepEqual(ids(d), ['material-one_pager', 'material-website', 'material-deck', 'material-contract', 'sell-replies', 'sell-people', 'content-post']);
  assert.equal(d.brief!.kit, 'No outreach yet: the one-pager, the page, the deck and the contract are not ready.');
  assert.deepEqual(d.orders!.find((o) => o.id === 'material-contract'), {
    id: 'material-contract', lane: 'materials', role: 'chief',
    goal: 'Make the contract template: one page a buyer signs, with what is delivered, by when, the price and refunds.',
    done: 'Report its link as the event material, kind contract.',
    facts: { offer: SAMPLE_OFFER.promise, price: '49.00 usd, once', terms: `https://earnkit.com/t/${p.slug}` },
  });
  const early = await tell(p, { drafts: [first('k1')] });
  assert.deepEqual(early.rejected, [{ in: 'drafts', at: [0], reason: NO_KIT }]);
  // Three links are not four: the gate stays, and only the missing kind is ordered the next day.
  await tell(p, { events: ['one_pager', 'website', 'deck'].map(material) }, on(0, 2));
  assert.equal((await tell(p, { drafts: [first('k2')] }, on(0, 3))).rejected![0].reason, NO_KIT);
  const d2 = await serve(p, on(1));
  assert.deepEqual([ids(d2).filter((id) => id.startsWith('material-')), ids(d2).includes('sell-first'), d2.brief!.kit], [['material-contract'], false, 'No outreach yet: the contract is not ready.']);
  // A done result with no link changes nothing: the order is back the next day, with no wait.
  await tell(p, { results: [{ order: 'material-contract', outcome: 'done' }] }, on(1, 1));
  assert.deepEqual(ids(await serve(p, on(2))).filter((id) => id.startsWith('material-')), ['material-contract']);
  // The fourth link: the day made before it issued no first-message order, so the draft waits for the next date.
  await tell(p, { events: [material('contract')] }, on(2, 1));
  assert.equal((await tell(p, { drafts: [first('k3')] }, on(2, 2))).rejected![0].reason, NO_SELL_ORDER);
  const d3 = await serve(p, on(3));
  assert.deepEqual([ids(d3).includes('sell-first'), d3.brief!.kit, ids(d3).some((id) => id.startsWith('material-')), Object.keys(d3.links!)], [true, undefined, false, [...KIT]]);
  assert.deepEqual((await tell(p, { drafts: [first('k4')] }, on(3, 1))).stored, { drafts: 1 });
});

test('follow-ups and replies to people already written to are not gated by the kit', { skip }, async () => {
  const p = await ready({}, 'sell');
  await seedPerson(p, 'old_friend', { status: 'replied', sentDaysAgo: 5 });
  await sql()`UPDATE brain_people SET replied_call = 'seeded' WHERE project_id = ${p.id} AND person = 'old_friend'`;
  await serve(p);
  assert.deepEqual((await tell(p, { drafts: [{ key: 'r1', person: 'old_friend', channel: 'x_dm', kind: 'reply' }, first('f1')] })).rejected, [{ in: 'drafts', at: [1], reason: NO_KIT }]);
});

test('while the kit is incomplete Materials is the last lane dropped for usage, and is never left out for room', { skip }, async () => {
  assert.deepEqual(KIT_CUT_ORDER, ['content', 'grants', 'build', 'start', 'grants_due', 'sell', 'materials']);
  const sized = sizeDay({ usedPct: 74, sharePct: 75, daysLeft: 5, lanes: ['materials', 'sell', 'content', 'build'], order: KIT_CUT_ORDER });
  assert.deepEqual([sized.kept, sized.held.map((h) => h.lane)], [['materials'], ['sell', 'build', 'content']]);
  // With the kit complete the v2.2 order holds: Sell is kept and Materials goes first.
  assert.deepEqual(sizeDay({ usedPct: 74, sharePct: 75, daysLeft: 5, lanes: ['materials', 'sell', 'content', 'build'] }).kept, ['sell']);
  const p = await ready({}, 'sell');
  const tight = await serve(p, SAMPLE_NOW, 74);
  assert.deepEqual([[...new Set(tight.orders!.map((o) => o.lane))], tight.held!.map((h) => h.lane).includes('sell')], [['materials'], true]);
  // Room: the longest record, people waiting and four material orders fit, and no material order is left out.
  const text = (await SAMPLES.kit_day!())[0];
  const full = JSON.parse(text) as DayReply;
  assert.ok(text.length <= BUDGETS.day.chars, String(text.length));
  assert.deepEqual([ids(full).filter((id) => id.startsWith('material-')).length, ids(full).includes('sell-first'), (full.held ?? []).some((h) => h.lane === 'materials'), full.record], [4, false, false, LONG_RECORD]);
});

test('the operator records a kit link in the database with the one line of the ledger, and the gate opens', { skip }, async () => {
  const p = await seedKitDay();
  for (const kind of KIT) {
    await sql().unsafe(`UPDATE brain_projects SET materials = materials || jsonb_build_object('${kind}', jsonb_build_object('url', 'https://example.com/${kind}', 'host', 'example.com', 'on', to_char(now(), 'YYYY-MM-DD'), 'said', '')) WHERE slug = '${p.slug}'`);
  }
  const d = await serve(p);
  assert.deepEqual([ids(d).includes('sell-first'), d.brief!.kit, d.brief!.materials_new!.map((m) => m.kind), Object.keys(d.links!)], [true, undefined, [...KIT], [...KIT]]);
});
