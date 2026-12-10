/**
 * Brain v2.2: the Grants lane. EarnKit runs the program search itself, at most once in 7 days, keeps the top 3
 * programs on the project and orders an application for each. An application is a draft in the batch (kind
 * `application`, `program` the catalog id) and is submitted only by the founder's tap.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { programFixture } from '../v5/fixtures/program';
import { listOpenPrograms, upsertProgram } from '../v5/programs';
import { isRefused } from '../v5/tool-input';
import { saveRecord } from '../v6/builders';
import { BuilderRecord } from '../v6/record';
import { day, type DayContext, type DayReply } from './day';
import { GRANTS_EVERY_DAYS, GRANTS_MAX, GRANTS_OFF_LINE, NOT_IN_ORDER, ONE_APPLICATION, PROGRAM_CLOSED, SEARCH_TIMEOUT_MS, type GrantSearch } from './grants';
import { APPLICATIONS_MAX, BAD_PROGRAM, NO_PERSON_HERE } from './guards';
import { GRANTS_ORDER } from './orders';
import { NO_DRAFT, NO_SELL_ORDER, applicationMaxLine, report, type ReportReply } from './report';
import { SAMPLE_NOW, SAMPLE_OFFER, seedEvent, seedMoney, seedProject, type Seeded } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
const HOUR = 3_600_000;
const on = (days: number, hours = 0): Date => new Date(SAMPLE_NOW.getTime() + days * 24 * HOUR + hours * HOUR);
const serve = async (p: Seeded, now: Date = SAMPLE_NOW, more: Partial<DayContext> = {}, args: Record<string, unknown> = {}): Promise<DayReply> => {
  const r = await day({ builderId: p.builderId, installationId: 1, now, ...more }, { project: p.slug, usage_pct: 10, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as DayReply;
};
const tell = async (p: Seeded, args: Record<string, unknown>, now: Date = on(0, 1)): Promise<ReportReply> => {
  const r = await report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
};
/** A project ready to sell. `record`: the founder's grant record holds a project under the brain project's name. */
async function ready(record = true, stage: 'validate' | 'build' | 'sell' = 'sell'): Promise<Seeded> {
  const p = await seedProject(stage, { ...SAMPLE_OFFER });
  await seedEvent(p, 'legal_review_logged', {}, { at: on(-13) });
  await seedMoney(p, 'verified_test', 4900, { at: on(-14) });
  if (record) await saveRecord(p.builderId, BuilderRecord.parse({ projects: [{ id: p.slug, name: 'Sample bot team', description: 'A bot team for solo founders.' }] }), SAMPLE_NOW);
  return p;
}
/** Three open catalog programs of this run's own, and one closed. */
async function catalog(tag: string): Promise<{ a: string; b: string; c: string; closed: string }> {
  const ids = { a: `brain-a-${tag}`, b: `brain-b-${tag}`, c: `brain-c-${tag}`, closed: `brain-closed-${tag}` };
  await upsertProgram(programFixture({ id: ids.a, title: 'Alpha Grants', ends_at: '2026-12-20T00:00:00Z' }), 'file', on(-1));
  await upsertProgram(programFixture({ id: ids.b, title: 'Beta Fund' }), 'file', on(-1));
  await upsertProgram(programFixture({ id: ids.c, title: 'Gamma Credits' }), 'file', on(-1));
  await upsertProgram(programFixture({ id: ids.closed, title: 'Closed Round', status: 'closed' }), 'file', on(-1));
  return ids;
}
const row = (id: string, title: string, more: Record<string, unknown> = {}) => ({ program_id: id, title, money: 'Up to $5,000', closes_at: null, in_person: false, ...more });
/** A stand-in for `find`: counts its calls and answers with the lists given. */
function fakeFind(reply: () => Record<string, unknown>): { find: GrantSearch; calls: unknown[] } {
  const calls: unknown[] = [];
  return { calls, find: (async (_ctx: unknown, input: unknown) => { calls.push(input); return reply(); }) as unknown as GrantSearch };
}
const application = (key: string, program: string, more: Record<string, unknown> = {}) => ({ key, kind: 'application', program, ...more });
const order = (d: DayReply, id = GRANTS_ORDER) => d.orders?.find((o) => o.id === id);
const kept = async (p: Seeded) => (await sql()`SELECT grants FROM brain_projects WHERE id = ${p.id}`)[0].grants;

test('with no project in the grant record the lane is skipped: one line in one brief, no search, no order, no question', { skip }, async () => {
  const p = await ready(false);
  const s = fakeFind(() => ({ ready: [row('x', 'X')], gaps: [] }));
  const d0 = await serve(p, SAMPLE_NOW, { grants: s });
  assert.deepEqual([d0.brief!.grants_off, order(d0), s.calls.length], [GRANTS_OFF_LINE, undefined, 0]);
  assert.equal(GRANTS_OFF_LINE, 'No grant programs are matched: the grant record has no project. Add one once and grants start.');
  const d1 = await serve(p, on(1), { grants: s });
  assert.deepEqual([d1.brief!.grants_off, order(d1), s.calls.length], [undefined, undefined, 0]);
  assert.deepEqual(await kept(p), { off: 'no_project', tried: '2026-12-17', said: '2026-12-16' });
  // A project there under another name is no clear match: the lane stays off, with no second line.
  await saveRecord(p.builderId, BuilderRecord.parse({ projects: [{ id: 'other-name', name: 'Only one', description: 'The only project.' }] }), on(1));
  const d2 = await serve(p, on(2), { grants: s });
  assert.deepEqual([s.calls.length, order(d2), d2.brief!.grants_off], [0, undefined, undefined]);
  // The day he has the project there, under the brain project's name, the search runs and the lane starts.
  await saveRecord(p.builderId, BuilderRecord.parse({ projects: [{ id: 'other-name', name: 'Only one', description: 'The only project.' }, { id: 'x1', name: p.slug.toUpperCase(), description: 'The same project.' }] }), on(2));
  const ids = await catalog(`off-${p.id}`);
  const s2 = fakeFind(() => ({ ready: [row(ids.b, 'Beta Fund')], gaps: [] }));
  const d3 = await serve(p, on(3), { grants: s2 });
  assert.deepEqual([s2.calls.length, order(d3)!.facts!.programs], [1, [{ id: ids.b, name: 'Beta Fund', money: 'Up to $5,000' }]]);
  assert.deepEqual(s2.calls[0], { project: { name: p.slug.toUpperCase(), description: 'The same project.' }, project_id: 'x1' });
});

test('the search runs once in 7 days, keeps at most 3 programs with catalog facts only, and the order carries them', { skip }, async () => {
  const p = await ready();
  const ids = await catalog(`s-${p.id}`);
  let fail = false;
  const s = fakeFind(() => {
    if (fail) throw new Error('down');
    return {
      ready: [row(ids.a, 'Alpha​ Grants\n' + 'x'.repeat(200), { closes_at: '2026-12-20T00:00:00.000Z', money: `Up to $5,000 ${'y'.repeat(200)}` }), row('in-person-one', 'Meetup', { in_person: true }), row('Not A Slug', 'Bad id')],
      gaps: [row(ids.b, 'Beta Fund'), row(ids.c, 'Gamma Credits', { gap: { what: 'a public demo link', kind: 'field', item: 'demo', effort: 'small', agent_can: true } }), row(`brain-d-${p.id}`, 'Delta')],
    };
  });
  const d = await serve(p, SAMPLE_NOW, { grants: s });
  assert.deepEqual([GRANTS_MAX, GRANTS_EVERY_DAYS, s.calls.length], [3, 7, 1]);
  const o = order(d)!;
  assert.deepEqual(o, {
    id: 'grants-apply', lane: 'grants', role: 'researcher',
    goal: 'Draft an application to each program below. Use the materials.',
    done: 'One draft per program in the batch, kind application, program its id. The founder submits.',
    facts: {
      programs: [
        { id: ids.a, name: `Alpha Grants ${'x'.repeat(47)}`, money: `Up to $5,000 ${'y'.repeat(27)}`, closes: '2026-12-20' },
        { id: ids.b, name: 'Beta Fund', money: 'Up to $5,000' },
        { id: ids.c, name: 'Gamma Credits', money: 'Up to $5,000', gap: 'a public demo link' },
      ],
    },
  });
  // Chief gets no grant tool and no search text: only the order. The same date and the next dates do not search again.
  await serve(p, on(0, 2), { grants: s });
  const d1 = await serve(p, on(1), { grants: s });
  assert.deepEqual([s.calls.length, (order(d1)!.facts!.programs as unknown[]).length], [1, 3]);
  // After 7 days it runs again. A search that fails keeps what was kept and is tried again the next date.
  fail = true;
  await serve(p, on(GRANTS_EVERY_DAYS), { grants: s });
  assert.deepEqual([s.calls.length, (await kept(p)).on, (await kept(p)).tried, (await kept(p)).programs.length], [2, '2026-12-16', '2026-12-23', 3]);
  await serve(p, on(GRANTS_EVERY_DAYS, 2), { grants: s });
  assert.equal(s.calls.length, 2);
  fail = false;
  await serve(p, on(GRANTS_EVERY_DAYS + 1), { grants: s });
  // The first program closed on the 20th: it is out of the catalog's open list and out of the order.
  assert.deepEqual([s.calls.length, (await kept(p)).on], [3, '2026-12-24']);
  // A project in intake, a killed one and the record read run no search.
  const i = await seedProject('intake', {});
  const s2 = fakeFind(() => ({ ready: [], gaps: [] }));
  await serve(i, SAMPLE_NOW, { grants: s2 });
  await day({ builderId: p.builderId, installationId: 1, now: on(20), grants: s2 }, { project: p.slug, read: 'record' });
  assert.equal(s2.calls.length, 0);
});

test('an application is taken only for a program of this project\'s order that is open, once, without a person, and is submitted only by a later tap', { skip }, async () => {
  const p = await ready();
  const other = await ready();
  const ids = await catalog(`a-${p.id}`);
  const extra = `brain-extra-${p.id}`;
  await upsertProgram(programFixture({ id: extra, title: 'Extra Fund' }), 'file', on(-1));
  const s = fakeFind(() => ({ ready: [row(ids.a, 'Alpha Grants', { closes_at: '2026-12-20T00:00:00Z' }), row(ids.b, 'Beta Fund'), row(ids.closed, 'Closed Round')], gaps: [] }));
  // The other founder's order holds another program.
  await serve(other, SAMPLE_NOW, { grants: fakeFind(() => ({ ready: [row(extra, 'Extra Fund')], gaps: [] })) });
  await serve(p, SAMPLE_NOW, { grants: s });
  const r = await tell(p, {
    drafts: [
      application('g-a', ids.a), application('g-extra', extra), application('g-none', 'no-such-program'), application('g-closed', ids.closed), application('g-priv', 'private-abc'),
      application('g-who', ids.b, { person: 'ada' }), application('g-a2', ids.a), application('g-b', ids.b, { channel: 'x_dm' }), { key: 'g-np', kind: 'application' },
      { key: 'g-first', kind: 'first', person: 'ada', channel: 'x_dm', program: ids.b },
    ],
    taps: [{ gate: 'batch', quote: 'Submitted.', sent: ['g-a'] }],
  });
  assert.deepEqual(r.stored, { taps: 1, drafts: 2 });
  assert.deepEqual(r.rejected, [
    { in: 'taps', at: [0], reason: NO_DRAFT, keys: ['g-a'] },
    { in: 'drafts', at: [1, 2], reason: NOT_IN_ORDER }, { in: 'drafts', at: [3], reason: PROGRAM_CLOSED }, { in: 'drafts', at: [4, 8, 9], reason: BAD_PROGRAM },
    { in: 'drafts', at: [5], reason: NO_PERSON_HERE }, { in: 'drafts', at: [6], reason: ONE_APPLICATION },
  ]);
  const ev = await sql()`SELECT state, channel, payload FROM brain_events WHERE project_id = ${p.id} AND idempotency_key = 'g-b'`;
  assert.deepEqual([ev[0].state, ev[0].channel, ev[0].payload], ['intended', null, { kind: 'application', program: ids.b, day: '2026-12-16' }]);
  // The other founder cannot tap this founder's key, nor draft for his program.
  const o = await tell(other, { drafts: [application('o-a', ids.a)], taps: [{ gate: 'batch', quote: 'x', sent: ['g-a'] }] });
  assert.deepEqual(o.rejected, [{ in: 'taps', at: [0], reason: NO_DRAFT, keys: ['g-a'] }, { in: 'drafts', at: [0], reason: NOT_IN_ORDER }]);
  // The founder's tap, in a later report. A program that closed since the draft is not recorded as submitted.
  await sql()`UPDATE programs SET status = 'closed' WHERE id = ${ids.b}`;
  const t = await tell(p, { taps: [{ gate: 'batch', quote: 'Submitted both.', sent: ['g-a', 'g-b'] }] }, on(0, 2));
  assert.deepEqual([t.stored, t.rejected], [{ submitted: 1, taps: 1 }, [{ in: 'taps', at: [0], reason: PROGRAM_CLOSED, keys: ['g-b'] }]]);
  assert.equal((await sql()`SELECT first_send_at FROM brain_projects WHERE id = ${p.id}`)[0].first_send_at, null);
  // Submitted once: no second application for the program, and it leaves the order.
  const d1 = await serve(p, on(1), { grants: s });
  assert.equal(order(d1), undefined);
  const again = await tell(p, { drafts: [application('g-a3', ids.a)] }, on(1, 1));
  assert.deepEqual(again.rejected, [{ in: 'drafts', at: [0], reason: NO_SELL_ORDER }]);
  // The record read counts them and names the programs submitted.
  const rec = (await day({ builderId: p.builderId, installationId: 1, now: on(1, 2) }, { project: p.slug, read: 'record' })) as unknown as { applications: unknown };
  assert.deepEqual(rec.applications, { submitted: 1, waiting: 1, programs: [ids.a] });
  assert.equal(APPLICATIONS_MAX, 3);
  assert.equal(typeof applicationMaxLine, 'string');
});

test('the order is issued until it has a done result, and not again until the next search; no application without the order', { skip }, async () => {
  const p = await ready();
  const ids = await catalog(`o-${p.id}`);
  const s = fakeFind(() => ({ ready: [row(ids.b, 'Beta Fund'), row(ids.c, 'Gamma Credits')], gaps: [] }));
  const d0 = await serve(p, SAMPLE_NOW, { grants: s });
  assert.deepEqual((order(d0)!.facts!.programs as { id: string }[]).map((x) => x.id), [ids.b, ids.c]);
  // Not done: issued again the next date, without a new search.
  const d1 = await serve(p, on(1), { grants: s });
  assert.equal(order(d1) !== undefined && s.calls.length === 1, true);
  await tell(p, { results: [{ order: GRANTS_ORDER, outcome: 'done' }], drafts: [application('g-b', ids.b)] }, on(1, 1));
  // Done: quiet until the next search, though one program has no application.
  const d2 = await serve(p, on(2), { grants: s });
  assert.equal(order(d2), undefined);
  const none = await tell(p, { drafts: [application('g-c', ids.c)] }, on(2, 1));
  assert.deepEqual(none.rejected, [{ in: 'drafts', at: [0], reason: NO_SELL_ORDER }]);
  // The next search leaves out the program that has an application waiting or sent.
  const d8 = await serve(p, on(GRANTS_EVERY_DAYS), { grants: s });
  assert.deepEqual([s.calls.length, (order(d8)!.facts!.programs as { id: string }[]).map((x) => x.id)], [2, [ids.c]]);
  // An application drafted under a search is still the founder's to submit after a newer search stopped keeping it.
  await tell(p, { drafts: [application('g-c', ids.c)] }, on(GRANTS_EVERY_DAYS, 1));
  await sql()`UPDATE brain_projects SET grants = jsonb_set(grants, '{programs}', '[]'::jsonb) WHERE id = ${p.id}`;
  const late = await tell(p, { taps: [{ gate: 'batch', quote: 'Submitted.', sent: ['g-c'] }] }, on(GRANTS_EVERY_DAYS, 2));
  assert.deepEqual([late.stored, late.rejected], [{ taps: 1, submitted: 1 }, undefined]);
});

/** Every row of the tables the grant product keeps its own state in, as text. */
async function grantState(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const t of ['installations', 'project_reports', 'applications', 'builders', 'programs']) out[t] = (await sql().unsafe(`SELECT x::text AS v FROM "${t}" x ORDER BY 1`)).map((r) => r.v as string);
  return out;
}

test('the real search writes nothing to the grant product: installations, saved reports, claims, builders and programs are unchanged', { skip }, async () => {
  const p = await ready();
  await catalog(`r-${p.id}`);
  const [inst] = await sql()`INSERT INTO installations (token_hash, builder_id, linked_at) VALUES (${'brain-grants-' + p.id}, ${p.builderId}, ${on(-9)}) RETURNING id`;
  const before = await grantState();
  const gh = (async () => { throw new Error('no network in tests'); }) as unknown as typeof fetch;
  const d = (await day({ builderId: p.builderId, installationId: inst.id as number, now: SAMPLE_NOW, grants: { gh } }, { project: p.slug, usage_pct: 10 })) as DayReply;
  assert.deepEqual(await grantState(), before);
  const g = await kept(p);
  assert.equal(g.on, '2026-12-16');
  assert.ok(g.programs.length >= 1 && g.programs.length <= GRANTS_MAX, JSON.stringify(g));
  // Only open catalog programs, each under its catalog title, and nothing but id, name, money, closing date and gap.
  const open = new Map((await listOpenPrograms(SAMPLE_NOW)).map((r) => [r.id, r.file.title]));
  for (const x of g.programs as Record<string, string>[]) {
    assert.equal(open.get(x.id)!.replace(/\s+/g, ' ').trim().slice(0, 60).trim(), x.name, x.id);
    assert.deepEqual(Object.keys(x).filter((k) => !['id', 'name', 'money', 'closes', 'gap'].includes(k)), []);
  }
  assert.deepEqual(order(d)!.facts!.programs, g.programs);
  // A second day call reads the kept result.
  await serve(p, on(0, 2), { grants: { gh } });
  assert.deepEqual([await kept(p), await grantState()], [g, before]);
});

test('parallel day calls run one search; a slow search and a record that cannot be read never fail the day and are tried again on the next date', { skip }, async () => {
  const p = await ready();
  const ids = await catalog(`q-${p.id}`);
  let calls = 0;
  const slowly: GrantSearch = async () => { calls++; await new Promise((r) => setTimeout(r, 60)); return { ready: [row(ids.b, 'Beta Fund')], gaps: [] }; };
  const both = await Promise.all([serve(p, SAMPLE_NOW, { grants: { find: slowly } }), serve(p, on(0, 0.01), { grants: { find: slowly } })]);
  assert.equal(calls, 1);
  assert.equal(both.every((d) => !isRefused(d)), true);
  assert.equal((await kept(p)).on, '2026-12-16');
  // A search past its time: the day answers without it, nothing is said, and the next date tries again.
  assert.equal(SEARCH_TIMEOUT_MS, 4000);
  const q = await ready();
  let slow = 0;
  const never: GrantSearch = () => { slow++; return new Promise(() => undefined); };
  const t0 = Date.now();
  const d0 = await serve(q, SAMPLE_NOW, { grants: { find: never, timeoutMs: 40 } });
  assert.ok(Date.now() - t0 < 3000);
  assert.deepEqual([order(d0), d0.brief!.grants_off, await kept(q)], [undefined, undefined, { tried: '2026-12-16' }]);
  await serve(q, on(0, 2), { grants: { find: never, timeoutMs: 40 } });
  assert.equal(slow, 1);
  // The founder's record cannot be read: the same.
  const broken = async () => { throw new Error('record unreadable'); };
  const d1 = await serve(q, on(1), { grants: { find: slowly, record: broken } });
  assert.deepEqual([order(d1), d1.brief!.grants_off, await kept(q)], [undefined, undefined, { tried: '2026-12-17' }]);
  const d2 = await serve(q, on(2), { grants: { find: slowly } });
  assert.deepEqual([(await kept(q)).on, order(d2) !== undefined], ['2026-12-18', true]);
});

test('one application per program per founder, across his projects', { skip }, async () => {
  const p = await ready();
  const made = await ready(false);
  await sql()`UPDATE brain_projects SET builder_id = ${p.builderId} WHERE id = ${made.id}`;
  const second: Seeded = { ...made, builderId: p.builderId };
  const ids = await catalog(`b-${p.id}`);
  const s = fakeFind(() => ({ ready: [row(ids.b, 'Beta Fund')], gaps: [] }));
  for (const x of [p, second]) await sql()`UPDATE brain_projects SET grants = ${sql().json({ on: '2026-12-16', tried: '2026-12-16', programs: [{ id: ids.b, name: 'Beta Fund', money: 'Up to $5,000' }] } as never)} WHERE id = ${x.id}`;
  await serve(p, SAMPLE_NOW, { grants: s });
  await tell(p, { drafts: [application('g-b', ids.b)] });
  // The other project of the same founder: the order no longer lists the program, and a draft for it is refused.
  const d = await day({ builderId: p.builderId, installationId: 1, now: on(0, 2), grants: s }, { project: second.slug, usage_pct: 10 });
  assert.equal(isRefused(d), false, JSON.stringify(d));
  assert.equal(order(d as DayReply), undefined);
  await sql()`UPDATE brain_days SET orders = orders || '[{"id":"grants-apply","lane":"grants","role":"researcher"}]'::jsonb WHERE project_id = ${second.id}`;
  const r = await report({ builderId: p.builderId, installationId: 1, now: on(0, 3) }, { project: second.slug, drafts: [application('g-b', ids.b)] });
  assert.deepEqual((r as ReportReply).rejected, [{ in: 'drafts', at: [0], reason: ONE_APPLICATION }]);
});
