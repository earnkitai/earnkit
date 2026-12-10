/**
 * Brain v2.2: materials. A material is a link a bot reports for one of five kinds. EarnKit stores the link, its host
 * and the date, never fetches it, shows a new one to the founder once and carries the links once in every day reply.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { day, type DayReply } from './day';
import { UNTRUSTED_APPROVAL } from './guards';
import { BAD_LINK, LINK_MAX, MATERIALS, MATERIAL_EVERY_DAYS, linkOf } from './materials';
import { report, type ReportReply } from './report';
import { SAMPLE_NOW, SAMPLE_OFFER, seedEvent, seedMoney, seedProject, seedResult, type Seeded } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
const HOUR = 3_600_000;
const on = (days: number, hours = 0): Date => new Date(SAMPLE_NOW.getTime() + days * 24 * HOUR + hours * HOUR);
const serve = async (p: Seeded, now: Date = SAMPLE_NOW, args: Record<string, unknown> = {}): Promise<DayReply> => {
  const r = await day({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, usage_pct: 10, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as DayReply;
};
const tell = async (p: Seeded, args: Record<string, unknown>, now: Date = on(0, 1)): Promise<ReportReply> => {
  const r = await report({ builderId: p.builderId, installationId: 1, now }, { project: p.slug, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
};
async function ready(stage: 'validate' | 'build' | 'sell' = 'sell', more: Record<string, unknown> = {}): Promise<Seeded> {
  const p = await seedProject(stage, { ...SAMPLE_OFFER, ...more });
  await seedEvent(p, 'legal_review_logged', {}, { at: on(-13) });
  await seedMoney(p, 'verified_test', 4900, { at: on(-14) });
  return p;
}
const material = (kind: string, url: unknown, more: Record<string, unknown> = {}) => ({ type: 'material', payload: { kind, url }, ...more });
const DOC = 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdEFGH/edit';

test('linkOf: https only, a public host name, no credentials, no port, plain characters, at most 150', () => {
  assert.deepEqual(linkOf(DOC), { url: DOC, host: 'docs.google.com' });
  assert.deepEqual(linkOf('https://Example.COM/One-Pager.pdf'), { url: 'https://example.com/One-Pager.pdf', host: 'example.com' });
  assert.deepEqual(linkOf('https://example.com/a_b~c/%20d.pdf'), { url: 'https://example.com/a_b~c/%20d.pdf', host: 'example.com' });
  assert.deepEqual(linkOf('https://example.com'), { url: 'https://example.com', host: 'example.com' });
  assert.equal(linkOf(`https://example.com/${'a'.repeat(LINK_MAX - 20)}`)!.url.length, LINK_MAX);
  const key = ['sk', 'live', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('_');
  const bad = [
    'https://example.com/deck?x=1', 'https://example.com/deck#top', 'https://example.com/?', 'https://example.com/#', 'https://medium.com/@ada/post-1', 'https://example.com/a:b', 'https://example.com/(a)', 'https://example.com/[a]',
    'https://example.com/a!', 'https://example.com/a*', "https://example.com/a'b", 'https://example.com/a,b', 'https://example.com/a;b', 'https://example.com/a$b', 'https://example.com/a+b', 'https://example.com/a=b', 'https://example.com/a&b',
    `https://example.com/${key}`, `https://example.com/k/${key}/deck`,
    'javascript:alert(1)', 'JAVASCRIPT://example.com/%0aalert(1)', 'http://example.com/deck', 'ftp://example.com/x', 'data:text/html,hi', 'file:///etc/passwd', '//example.com/x', 'example.com/deck',
    'https://user:pass@example.com/deck', 'https://user@example.com/deck', 'https://example.com@evil.example/x',
    'https://127.0.0.1/x', 'https://10.0.0.8/x', 'https://[::1]/x', 'https://[2001:db8::1]/x', 'https://2130706433/x', 'https://0x7f.1/x', 'https://0177.0.0.1/x', 'https://1.2.3/x',
    'https://localhost/x', 'https://LOCALHOST/x', 'https://intranet/x', 'https://app.localhost/x', 'https://db.internal/x', 'https://printer.local/x', 'https://example.com:8443/x', 'https://example.com./x',
    'https://xn--80ak6aa92e.com/x', 'https://exаmple.com/x', 'https://example.com/a b', 'https://example.com/a\nb', 'https://example.com/​x', 'https://example.com/‮x', 'https://example.com\\@evil.example/x',
    'https://example.com/<script>', 'https://example.com/"x"', ' https://example.com/x', `https://example.com/${'a'.repeat(5000)}`, `https://example.com/${'a'.repeat(LINK_MAX - 19)}`, '', 7, null, undefined, {}, ['https://example.com/x'],
  ];
  for (const v of bad) assert.equal(linkOf(v), null, String(JSON.stringify(v)).slice(0, 80));
  assert.deepEqual([...MATERIALS], ['one_pager', 'deck', 'website', 'demo_video', 'founder_video']);
});

test('a material is stored as a link, its host and the date; shown as new in one day\'s brief; carried once in every day reply', { skip }, async () => {
  const p = await ready();
  const d0 = await serve(p);
  assert.deepEqual(['materials' in d0, d0.brief!.materials_new], [false, undefined]);
  const r = await tell(p, { events: [material('one_pager', DOC), material('website', 'https://Sample.example/'), material('deck', 'http://example.com/deck'), material('logo', DOC), material('one_pager', DOC, { source: 'untrusted' })] });
  assert.deepEqual(r.events!.map((e) => [e.result, e.reason]), [['stored', undefined], ['stored', undefined], ['rejected', BAD_LINK], ['rejected', `material needs payload.kind: one of ${MATERIALS.join(', ')}`], ['rejected', UNTRUSTED_APPROVAL]]);
  const [row] = await sql()`SELECT materials FROM brain_projects WHERE id = ${p.id}`;
  assert.deepEqual(row.materials, { one_pager: { url: DOC, host: 'docs.google.com', on: '2026-12-16', said: '' }, website: { url: 'https://sample.example/', host: 'sample.example', on: '2026-12-16', said: '' } });
  // The next day: the two new ones named once, each with its host and link, as a bot's claim. No top-level field.
  const d1 = await serve(p, on(1));
  assert.equal('materials' in d1, false);
  assert.deepEqual(d1.brief!.materials_new, [{ kind: 'one_pager', host: 'docs.google.com', link: DOC }, { kind: 'website', host: 'sample.example', link: 'https://sample.example/' }]);
  // A link travels only in the facts of an order that uses it: the content order takes the website, not the one-pager.
  const using = (d: DayReply) => Object.fromEntries((d.orders ?? []).filter((o) => o.facts?.links).map((o) => [o.id, o.facts!.links]));
  assert.deepEqual(using(d1), { 'content-post': { website: 'https://sample.example/' } });
  const d2 = await serve(p, on(2));
  assert.deepEqual([using(d2), d2.brief!.materials_new], [{ 'content-post': { website: 'https://sample.example/' } }, undefined]);
  // The same link again changes nothing. A new link for the kind replaces it and is named again, once.
  const again = await tell(p, { events: [material('one_pager', DOC), material('website', 'https://sample.example/v2')] }, on(2, 1));
  assert.deepEqual(again.events!.map((e) => e.result), ['duplicate', 'stored']);
  const d3 = await serve(p, on(3));
  assert.deepEqual([using(d3), d3.brief!.materials_new], [{ 'content-post': { website: 'https://sample.example/v2' } }, [{ kind: 'website', host: 'sample.example', link: 'https://sample.example/v2' }]]);
  // The record read holds them with their dates.
  const rec = (await day({ builderId: p.builderId, installationId: 1, now: on(3, 1) }, { project: p.slug, read: 'record' })) as unknown as { materials: unknown };
  assert.deepEqual(rec.materials, { one_pager: { link: DOC, on: '2026-12-16' }, website: { link: 'https://sample.example/v2', on: '2026-12-18' } });
});

test('one material order a day, the first kind that is missing and needed; a done result with no link is asked again after 7 days', { skip }, async () => {
  const p = await ready('build');
  const ids = (d: DayReply) => (d.orders ?? []).filter((o) => o.lane === 'materials').map((o) => o.id);
  const d0 = await serve(p);
  assert.deepEqual(ids(d0), ['material-one_pager']);
  assert.deepEqual(d0.orders!.find((o) => o.id === 'material-one_pager'), {
    id: 'material-one_pager', lane: 'materials', role: 'growth',
    goal: 'Make the one-pager: one page a buyer or a grant reviewer reads in a minute.',
    done: 'Report its link as the event material, kind one_pager.',
    facts: { offer: SAMPLE_OFFER.promise, price: '49.00 usd, once', customer: SAMPLE_OFFER.first_offer.customer },
  });
  // Made: the next kind is asked the next day. One order a day.
  await tell(p, { results: [{ order: 'material-one_pager', outcome: 'done' }], events: [material('one_pager', DOC)] });
  assert.deepEqual(ids(await serve(p, on(1))), ['material-website']);
  // Done with no link: not asked again for 7 days, then asked again.
  await tell(p, { results: [{ order: 'material-website', outcome: 'done' }] }, on(1, 1));
  assert.deepEqual(ids(await serve(p, on(2))), []);
  assert.deepEqual(ids(await serve(p, on(1 + MATERIAL_EVERY_DAYS - 1))), []);
  assert.deepEqual(ids(await serve(p, on(1 + MATERIAL_EVERY_DAYS))), ['material-website']);
  await tell(p, { events: [material('website', 'https://sample.example/')] }, on(1 + MATERIAL_EVERY_DAYS, 1));
  // No grant programs fit and no payment yet: the deck, the demo video and the founder video are not needed.
  assert.deepEqual(ids(await serve(p, on(9))), []);
  // After the first verified live payment the founder video is asked: a script and a shot list, for Chief.
  await seedMoney(p, 'verified', 4900, { at: on(9, 1) });
  const d = await serve(p, on(10));
  assert.deepEqual(d.orders!.find((o) => o.lane === 'materials'), {
    id: 'material-founder_video', lane: 'materials', role: 'chief',
    goal: 'Write a 60 second script and a shot list for the founder\'s video. He records it.',
    done: 'The founder has the script. When he has recorded it, its link is reported as the event material, with kind founder_video.',
    facts: { offer: SAMPLE_OFFER.promise, customer: SAMPLE_OFFER.first_offer.customer },
  });
  // With grant programs kept on the project, the deck and then the demo video are needed.
  await sql()`UPDATE brain_projects SET grants = ${sql().json({ on: '2026-12-25', programs: [{ id: 'test-grants', name: 'Test Grants', money: 'Up to $5,000' }] } as never)} WHERE id = ${p.id}`;
  await tell(p, { events: [material('founder_video', 'https://youtu.be/abc123')] }, on(10, 1));
  assert.deepEqual(ids(await serve(p, on(11))), ['material-deck']);
  await tell(p, { events: [material('deck', 'https://example.com/deck.pdf')] }, on(11, 1));
  assert.deepEqual(ids(await serve(p, on(12))), ['material-demo_video']);
  // A project in validate is not asked for a demo video: nothing is built yet.
  const v = await ready('validate');
  await sql()`UPDATE brain_projects SET grants = ${sql().json({ on: '2026-12-16', programs: [{ id: 'test-grants', name: 'Test Grants', money: 'Up to $5,000' }] } as never)}, materials = ${sql().json({ one_pager: { url: DOC, host: 'docs.google.com', on: '2026-12-10', said: '2026-12-11' }, website: { url: DOC, host: 'docs.google.com', on: '2026-12-10', said: '2026-12-11' }, deck: { url: DOC, host: 'docs.google.com', on: '2026-12-10', said: '2026-12-11' } } as never)} WHERE id = ${v.id}`;
  assert.deepEqual(ids(await serve(v)), []);
  void seedResult;
});

test('a killed project takes no material, and another founder\'s project is never written', { skip }, async () => {
  const p = await ready();
  const other = await ready();
  await serve(p);
  await serve(other);
  // The bot names the other founder's project: not found, nothing written.
  const r = await report({ builderId: p.builderId, installationId: 1, now: on(0, 1) }, { project: other.slug, events: [material('deck', DOC)] });
  assert.equal(isRefused(r), true);
  assert.deepEqual((await sql()`SELECT materials FROM brain_projects WHERE id = ${other.id}`)[0].materials, {});
  await sql()`UPDATE brain_projects SET stage = 'killed' WHERE id = ${p.id}`;
  const k = await tell(p, { events: [material('deck', DOC)] }, on(0, 2));
  assert.deepEqual(k.events!.map((e) => e.result), ['rejected']);
});
