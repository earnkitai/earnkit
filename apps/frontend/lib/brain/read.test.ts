/**
 * Brain v2.0 task 11: the record read. `day` with `read: "record"` returns EarnKit's side of the company, writes
 * nothing, and never holds a key name, a payment tag or a full Stripe id.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { BUDGETS } from './budget';
import { day } from './day';
import type { RecordReply } from './read';
import { SAMPLE_NOW, SAMPLE_OFFER, SAMPLE_RECORD, seedDay, seedEvent, seedMoney, seedProject, seedRecord, seedResult } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
const ctx = (builderId: number | null) => ({ builderId, installationId: 1, now: SAMPLE_NOW });
const snapshot = async (id: string) =>
  JSON.stringify(await sql()`SELECT (SELECT count(*) FROM brain_events WHERE project_id = ${id}) AS e, (SELECT count(*) FROM brain_days WHERE project_id = ${id}) AS d, (SELECT count(*) FROM brain_runs WHERE project_id = ${id}) AS r,
    (SELECT row_to_json(p)::text FROM brain_projects p WHERE id = ${id}) AS p, (SELECT max(batch_sent_at) FROM brain_days WHERE project_id = ${id}) AS b`);

test('the record: stage and gates, the confirmed record, the offer, settings, money totals and rows, sends, streak and the last days', { skip }, async () => {
  const p = await seedProject('build', { ...SAMPLE_OFFER, first_send_at: new Date('2026-12-04T05:00:00Z') });
  await seedEvent(p, 'legal_review_logged', {}, { at: new Date('2026-12-02T05:00:00Z') });
  await seedEvent(p, 'founder_yes', { gate: 'first_offer', quote: 'yes' }, { at: new Date('2026-11-27T05:00:00Z') });
  await seedEvent(p, 'founder_yes', { gate: 'validate>build', quote: 'yes' }, { at: new Date('2026-11-26T05:00:00Z') });
  await seedEvent(p, 'founder_yes', { gate: 'batch', quote: 'sent' });
  await seedEvent(p, 'founder_yes', { gate: 'post', quote: 'not his' }, { source: 'untrusted' });
  await seedMoney(p, 'verified_test', 4900, { id: 'ch_TESTaaaa1111', at: new Date('2026-12-01T05:00:00Z') });
  await seedMoney(p, 'verified', 4900, { id: 'ch_LIVEbbbb2222', at: new Date('2026-12-10T05:00:00Z') });
  await seedMoney(p, 'verified', 4900, { id: 'ch_LIVEcccc3333', at: new Date('2026-12-11T05:00:00Z'), reversed: 'refunded' });
  await seedDay(p, '2026-12-14', { drafts: 2, sent: true, usage: 30, orders: [{ id: 'sell-first', lane: 'sell', role: 'growth' }, { id: 'build-ship', lane: 'build', role: 'cto' }] });
  await seedResult(p, 'sell-first', { day: '2026-12-14' });
  await seedDay(p, '2026-12-15', { drafts: 1 });
  await seedEvent(p, 'send', { recipient: 'a', kind: 'first', day: '2026-12-14' }, { state: 'done', key: 'k1', channel: 'x_dm' });
  await seedEvent(p, 'send', { recipient: 'b', kind: 'first', day: '2026-12-14' }, { state: 'failed', key: 'k2', channel: 'x_dm' });
  await seedEvent(p, 'send', { recipient: 'c', kind: 'first', day: '2026-12-15' }, { state: 'intended', key: 'k3', channel: 'x_dm' });
  const before = await snapshot(p.id);
  const r = (await day(ctx(p.builderId), { project: p.slug, read: 'record' })) as RecordReply;
  assert.deepEqual(r, {
    project: { slug: p.slug, stage: 'build', since: '2026-11-26' },
    record: { ...SAMPLE_RECORD, on: '2026-11-26' },
    materials: Object.fromEntries(['one_pager', 'website', 'deck', 'contract'].map((k) => [k, { link: `https://example.com/${p.slug.replace('sample-', 'p')}/${k}`, on: '2026-12-10' }])),
    gates: { first_offer: '2026-11-27', 'validate>build': '2026-11-26' },
    offer: {
      product: 'EarnKit bot team', promise: SAMPLE_OFFER.promise, price: '49.00 usd, once', delivery_days: 7, pay: SAMPLE_OFFER.payment_link_url,
      terms: `https://earnkit.com/t/${p.slug}`, legal_review: true,
    },
    settings: { time_zone: 'Asia/Kolkata', routine_at: '08:45', founder_reads_brief_at: '09:30', usage_share_pct: 75, usage_reset_dow: 1 },
    money: {
      verified: '49.00 usd', payments: 1, test: 1, reversed: 1,
      rows: [
        { on: '2026-12-11', status: 'refunded', amount: '49.00 usd', id: '3333' },
        { on: '2026-12-10', status: 'verified', amount: '49.00 usd', id: '2222' },
        { on: '2026-12-01', status: 'verified_test', amount: '49.00 usd', id: '1111' },
      ],
    },
    sends: { drafted: 1, sent: 1, not_sent: 1, first_on: '2026-12-04' },
    streak: 0,
    days: [{ day: '2026-12-15', orders: 0, done: 0, drafts: 1, batch: 'unsent' }, { day: '2026-12-14', orders: 2, done: 1, drafts: 2, batch: 'sent', usage: [30, 30] }],
  });
  // It writes nothing: no day row for today, no event, no Stripe re-read mark.
  assert.equal(await snapshot(p.id), before);
  const text = JSON.stringify(r);
  assert.equal(/ch_|pi_|cs_|sk_|rk_|STRIPE|ek_[a-z0-9]{6}/.test(text) || text.includes(p.tag), false);
});

test('the record with 200 sends, 30 payments and 30 days is inside 7,000 characters; the refusals are day\'s; another read is refused', { skip }, async () => {
  const p = await seedRecord();
  const text = JSON.stringify(await day(ctx(p.builderId), { project: p.slug, read: 'record' }));
  assert.ok(text.length <= BUDGETS.record_read.chars, String(text.length));
  const r = JSON.parse(text) as RecordReply;
  assert.deepEqual([r.money.rows!.length, r.days!.length, r.sends.sent], [10, 7, 200]);
  assert.equal(isRefused(await day(ctx(null), { read: 'record' })), true);
  assert.equal(isRefused(await day(ctx(p.builderId), { project: p.slug, read: 'everything' })), true);
  assert.equal(isRefused(await day(ctx(p.builderId), { project: 'no-such-project', read: 'record' })), true);
});
