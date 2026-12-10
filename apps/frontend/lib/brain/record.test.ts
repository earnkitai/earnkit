/**
 * Brain v2.3: the record. A bot proposes it, a day reply shows it, the founder's tap in a later report confirms it,
 * and only the confirmed one reaches a reply's `record`. With none confirmed the only order is `record`.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { day, type DayReply } from './day';
import { INTAKE_NOT_DONE } from './guards';
import { BUYER_MAX, KILLED_RECORD, NOT_SHOWN, NO_RECORD, RECORD_MAX, RECORD_SHAPE, RECORD_TOO_LONG, readRec, sizeOf, type Rec } from './record';
import { report, type ReportReply } from './report';
import { SAMPLE_NOW, SAMPLE_OFFER, SAMPLE_RECORD, seedEvent, seedMoney, seedProject, seedResult, seedYes, type Seeded } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
const HOUR = 3_600_000;
const on = (days: number, hours = 0): Date => new Date(SAMPLE_NOW.getTime() + days * 24 * HOUR + hours * HOUR);
const serve = async (p: Seeded, now: Date = SAMPLE_NOW): Promise<DayReply> => {
  const r = await day({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, usage_pct: 10 });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as DayReply;
};
const tell = async (p: Seeded, args: Record<string, unknown>, now: Date = on(0, 1)): Promise<ReportReply> => {
  const r = await report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
};
const propose = (rec: Record<string, unknown> = SAMPLE_RECORD) => ({ events: [{ type: 'record_set', payload: rec }] });
const yes = { taps: [{ gate: 'record', quote: 'Yes, that is right.' }] };
const kept = async (p: Seeded) => (await sql()`SELECT record FROM brain_projects WHERE id = ${p.id}`)[0].record as { confirmed?: { rec: Rec; on: string }; proposed?: { rec: Rec; shown?: string } };
const ids = (d: DayReply) => (d.orders ?? []).map((o) => o.id);
const reason = (r: ReportReply) => r.events?.[0].reason ?? r.rejected?.[0].reason;

test('readRec: a whole record of clean lines, keys in one order; a bad field is refused by name and never cut', () => {
  const read = readRec({ x: 'https://x.com/asha_builds', buyers: ['  Solo​ founders\n with no sales. '], idea: 'One\tidea.', company: 'Co', about: 'Founder.', name: 'Asha‮ Rao' });
  assert.deepEqual(read, { ok: true, rec: { name: 'Asha Rao', about: 'Founder.', company: 'Co', idea: 'One idea.', buyers: ['Solo founders with no sales.'], x: 'https://x.com/asha_builds' } });
  const bad = (more: Record<string, unknown>) => { const r = readRec({ ...SAMPLE_RECORD, ...more }); return r.ok ? null : r.reason; };
  assert.match(bad({ name: 'n'.repeat(61) })!, /^record_set needs name: one line of plain text, at most 60 characters/);
  assert.match(bad({ idea: '' })!, /^record_set needs idea/);
  assert.match(bad({ about: 7 })!, /^record_set needs about/);
  assert.equal(bad({ buyers: [] }), RECORD_SHAPE);
  assert.equal(bad({ buyers: ['a', 'b', 'c'] }), RECORD_SHAPE);
  assert.match(bad({ buyers: ['b'.repeat(BUYER_MAX + 1)] })!, /^record_set needs buyers/);
  assert.equal(bad({ phone: '1' }), RECORD_SHAPE);
  assert.match(bad({ x: 'https://example.com/asha' })!, /^record_set x: an https link on x.com or twitter.com/);
  assert.match(bad({ github: 'https://github.com.evil.example/a' })!, /^record_set github/);
  assert.match(bad({ site: 'http://example.com' })!, /^record_set site: an https link to a public host name/);
  assert.match(bad({ site: 'https://example.com/?a=1' })!, /^record_set site/);
  // A value shaped like a key is refused whole. The fake is built here, at run time.
  assert.match(bad({ about: `My key is ${['sk', 'live', 'a'.repeat(32)].join('_')}` })!, /^record_set needs about/);
  // The whole record holds at most RECORD_MAX characters.
  const full = { name: 'n'.repeat(60), about: 'a'.repeat(120), company: 'c'.repeat(120), idea: 'i'.repeat(160), buyers: ['b'.repeat(100), 'b'.repeat(40)] };
  assert.deepEqual([sizeOf(full), readRec(full).ok], [RECORD_MAX, true]);
  assert.equal(bad({ ...full, site: 'https://example.com' }), RECORD_TOO_LONG);
  // No refusal repeats what was sent.
  assert.equal(JSON.stringify(readRec({ ...SAMPLE_RECORD, name: 'MARKER'.repeat(20) })).includes('MARKER'), false);
});

test('a project with no record gets one order, record; a proposal is shown as a claim and reaches no order; the founder\'s yes in a later report makes it the record', { skip }, async () => {
  const p = await seedProject('intake', { record: {} });
  const d1 = await serve(p);
  assert.deepEqual([ids(d1), d1.orders![0].role, d1.record, JSON.stringify(d1).includes('A bot team for solo founders')], [['record'], 'chief', undefined, false]);
  // No draft and no move out of intake without a record.
  const early = await tell(p, { drafts: [{ key: 'k1', kind: 'post', channel: 'x' }] });
  assert.equal(reason(early), NO_RECORD);
  const r1 = await tell(p, { results: [{ order: 'record', outcome: 'done' }], ...propose() }, on(0, 2));
  assert.deepEqual([r1.events![0].result, JSON.stringify(r1).includes('Asha')], ['stored', false]);
  assert.equal((await kept(p)).proposed!.shown, undefined);
  // The same date again: the proposal is in the brief, nowhere else, and the reply asks for the yes.
  const d2 = await serve(p, on(0, 3));
  assert.deepEqual([d2.brief!.record_proposed, d2.brief!.needs_yes, d2.record, d2.orders, d2.nothing_due], [SAMPLE_RECORD, ['record'], undefined, undefined, undefined]);
  assert.equal((await kept(p)).proposed!.shown, '2026-12-16');
  const r2 = await tell(p, yes, on(0, 4));
  assert.deepEqual([r2.stored, r2.show_to_builder], [{ taps: 1 }, 'The record is confirmed.']);
  assert.deepEqual(await kept(p), { confirmed: { rec: SAMPLE_RECORD, on: '2026-12-16' } });
  // The yes is used: a second tap finds nothing to confirm.
  assert.equal(reason(await tell(p, yes, on(0, 5))), NOT_SHOWN);
  // The next date: the intake orders, and the record once on the reply.
  const d3 = await serve(p, on(1));
  assert.deepEqual([ids(d3), d3.record, d3.brief!.record_proposed], [['intake-researcher-demand', 'intake-cto-delivery-paragraph', 'intake-growth-count', 'intake-chief-card'], SAMPLE_RECORD, undefined]);
  assert.equal(JSON.stringify(d3.orders).includes('Asha'), false);
});

test('a project made before the record, in any stage, is asked for one on its next day and gets no other order', { skip }, async () => {
  const p = await seedProject('sell', { ...SAMPLE_OFFER, record: {}, first_send_at: on(-12) });
  await seedEvent(p, 'legal_review_logged', {}, { at: on(-13) });
  await seedMoney(p, 'verified_test', 4900, { at: on(-14) });
  const d = await serve(p);
  assert.deepEqual([ids(d), d.record, d.brief!.needs_yes], [['record'], undefined, undefined]);
  assert.equal(JSON.stringify(d).includes('A bot team for solo founders'), false);
});

test('a project with no idea keeps its ideas order until a record is proposed', { skip }, async () => {
  const p = await seedProject('intake', { record: {}, idea_raw: null });
  assert.deepEqual(ids(await serve(p)), ['intake-ideas']);
  await tell(p, propose());
  const next = await serve(p, on(1));
  assert.deepEqual([ids(next), next.brief!.needs_yes], [[], ['record']]);
});

test('the yes counts only for a proposal a day reply showed, made by an earlier report; a new proposal needs its own yes', { skip }, async () => {
  const p = await seedProject('intake', { record: {} });
  await serve(p);
  // Proposed and confirmed in one call: the tap finds no shown proposal.
  const both = await tell(p, { ...propose(), ...yes });
  assert.deepEqual([reason(both), both.events![0].result, (await kept(p)).confirmed], [NOT_SHOWN, 'stored', undefined]);
  // Proposed, never shown by a day reply: refused.
  assert.equal(reason(await tell(p, yes, on(0, 2))), NOT_SHOWN);
  await serve(p, on(0, 3));
  // Shown, then replaced by another proposal in the report that carries the tap: the tap confirms what was shown.
  const other = { ...SAMPLE_RECORD, idea: 'Something the founder never saw.' };
  await tell(p, { ...yes, ...propose(other) }, on(0, 4));
  const k = await kept(p);
  assert.deepEqual([k.confirmed!.rec, k.proposed!.rec.idea, k.proposed!.shown], [SAMPLE_RECORD, other.idea, undefined]);
  // The new proposal was not shown: a tap right after does not confirm it.
  assert.equal(reason(await tell(p, yes, on(0, 5))), NOT_SHOWN);
  assert.equal((await kept(p)).confirmed!.rec.idea, SAMPLE_RECORD.idea);
});

test('a change goes the same way: orders keep the confirmed record until the yes, and the old one is kept in events', { skip }, async () => {
  const p = await seedProject('intake');
  const changed = { ...SAMPLE_RECORD, idea: 'A changed idea line.' };
  await serve(p);
  await tell(p, propose(changed));
  const shown = await serve(p, on(1));
  assert.deepEqual([shown.record!.idea, shown.brief!.record_proposed!.idea, shown.brief!.needs_yes!.includes('record')], [SAMPLE_RECORD.idea, changed.idea, true]);
  // The same proposal again changes nothing. The confirmed record sent again withdraws the proposal.
  assert.equal((await tell(p, propose(changed), on(1, 1))).events![0].result, 'duplicate');
  await tell(p, propose(), on(1, 2));
  assert.equal((await kept(p)).proposed, undefined);
  await tell(p, propose(changed), on(1, 3));
  await serve(p, on(2));
  await tell(p, yes, on(2, 1));
  assert.equal((await serve(p, on(3))).record!.idea, changed.idea);
  const [e] = await sql()`SELECT payload FROM brain_events WHERE project_id = ${p.id} AND type = 'record_confirmed'`;
  assert.deepEqual([e.payload.record.idea, e.payload.was.idea], [changed.idea, SAMPLE_RECORD.idea]);
});

test('a record is never taken as untrusted, never by a stopped project, and record_confirmed is the brain\'s own event', { skip }, async () => {
  const p = await seedProject('intake', { record: {} });
  await serve(p);
  const r = await tell(p, { events: [{ type: 'record_set', source: 'untrusted', payload: SAMPLE_RECORD }, { type: 'record_confirmed', payload: { record: SAMPLE_RECORD } }] });
  assert.deepEqual(r.events!.map((e) => e.reason), ['an approval or a side effect cannot come from an untrusted source', "this is the brain's own event type"]);
  assert.deepEqual(await kept(p), {});
  const k = await seedProject('killed', { record: {} });
  await sql()`INSERT INTO brain_days (project_id, day, served_at, orders) VALUES (${k.id}, '2026-12-15', ${on(-1)}, '[]'::jsonb)`;
  assert.equal(reason(await tell(k, propose())), KILLED_RECORD);
});

test('a project does not leave intake without a confirmed record', { skip }, async () => {
  const p = await seedProject('intake', { ...SAMPLE_OFFER, record: {} });
  for (const id of ['intake-researcher-demand', 'intake-cto-delivery-paragraph', 'intake-growth-count']) await seedResult(p, id, { at: on(-1) });
  await serve(p);
  await seedYes(p, 'intake>validate', on(0, 0.5));
  assert.equal(reason(await tell(p, { events: [{ type: 'stage_change', payload: { to: 'validate' } }] })), INTAKE_NOT_DONE);
});
