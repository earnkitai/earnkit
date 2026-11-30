/**
 * v3.8 G-B I D: `won` takes a non-cash win (credits with an amount) and carries sent_at the way rejected does. G-B rerun
 * (Nov 30): credits wins (Tavily, Algolia, Daytona, Exa, Atlassian, Braintrust) stayed applied: won asked for a dollar
 * amount, and sent_at went with applied only. Credits are kept apart from money in every total, never as dollars.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { track } from '../v5/track';
import { ledgerCounts, summary } from '../v5/ledger';
import { programFixture } from '../v5/fixtures/program';
import { upsertProgram } from '../v5/programs';
import { readAmount } from '../v5/amount';
import { moneyText } from '../v5/programs-read';

after(() => sql().end());
beforeEach(() => {
  process.env.EARNKIT_FLAGS = 'private_rows,track_v2';
});
afterEach(() => {
  delete process.env.EARNKIT_FLAGS;
});

const NOW = new Date('2026-11-30T05:40:00Z');
async function ctx() {
  const [r] = await sql()`INSERT INTO installations (token_hash) VALUES (${'cw-' + Math.random()}) RETURNING id`;
  return { installationId: r.id as number, builderId: null, now: NOW };
}
const owner = (c: { installationId: number }) => `i:${c.installationId}`;
const row = async (o: string, id: string) =>
  (await sql()<{ status: string; amount_usd: string | null; amounts: Record<string, number> | null; sent_at: Date | null }[]>`
    SELECT status, amount_usd, amounts, sent_at FROM applications WHERE owner = ${o} AND program_id = ${id}`)[0];

test('readAmount and moneyText: credits are a unit of their own, never dollars', () => {
  assert.deepEqual(readAmount({ amount: 5000, currency: 'credits' }), { value: 5000, currency: 'CREDITS' });
  assert.deepEqual(readAmount({ amount: '5,000 credits' }), { value: 5000, currency: 'CREDITS' });
  assert.deepEqual(readAmount({ amount: '25k Credits' }), { value: 25000, currency: 'CREDITS' });
  assert.equal(readAmount({ amount: '$5000 credits' }), 'bad');
  assert.equal(moneyText(5000, 'CREDITS'), '5,000 credits');
});

test('Tavily, as G-B left it: an applied private row is won with credits, and the ledger shows credits apart', async () => {
  const c = await ctx();
  const name = `Tavily for Startups ${Math.random().toString(36).slice(2, 7)}`;
  const sent = await track(c, { program_id: name, program_url: 'https://tavily.com/startups', status: 'applied', submitted_by: 'builder', sent_at: '2026-11-04', proof: { confirmation: 'Confirmation page reached Nov 4' } });
  assert.equal(sent.refused, undefined, sent.agent_note);
  const id = sent.program_id!;
  const won = await track(c, { program_id: id, status: 'won', amount: 5000, unit: 'credits', submitted_by: 'builder' });
  assert.equal(won.refused, undefined, won.agent_note);
  assert.match(won.show_to_builder, /5,000 credits/);
  const r = await row(owner(c), id);
  assert.deepEqual([r.status, r.amount_usd, r.amounts], ['won', null, { CREDITS: 5000 }]);
  const l = await summary(owner(c), [], NOW);
  assert.equal(l.won_usd, 0);
  assert.deepEqual(l.won_other, [{ currency: 'CREDITS', amount: 5000 }]);
  assert.equal(ledgerCounts(l), '1 sent, 1 won (5,000 credits).');
});

test('a builder\'s won with sent_at and no send tracked records the send first, dated (private and catalog)', async () => {
  const c = await ctx();
  const name = `Exa for Startups ${Math.random().toString(36).slice(2, 7)}`;
  const priv = await track(c, { program_id: name, program_url: 'https://exa.ai/startups', status: 'won', amount: '10000 credits', submitted_by: 'builder', sent_at: '2026-11-08' });
  assert.equal(priv.refused, undefined, priv.agent_note);
  const p = await row(owner(c), priv.program_id!);
  assert.deepEqual([p.status, p.amounts, p.sent_at?.toISOString()], ['won', { CREDITS: 10000 }, '2026-11-08T12:00:00.000Z']);
  const id = `gbi-d-cat-${c.installationId}`;
  await upsertProgram(programFixture({ id, title: 'Credits Catalog Grant', max_award_usd: 1000 }), 'file', NOW);
  const cat = await track(c, { program_id: id, status: 'won', amount: 50000, currency: 'credits', submitted_by: 'builder', sent_at: '2026-11-10', proof: { url: 'https://example.org/entry/9' } });
  assert.equal(cat.refused, undefined, cat.agent_note);
  const k = await row(owner(c), id);
  // 50,000 credits is never weighed against the $1,000 cap: credits are no cash.
  assert.deepEqual([k.status, k.amount_usd, k.amounts, k.sent_at?.toISOString()], ['won', null, { CREDITS: 50000 }, '2026-11-10T12:00:00.000Z']);
  const l = await summary(owner(c), [], NOW);
  assert.equal(l.won_usd, 0);
  assert.deepEqual(l.won_other, [{ currency: 'CREDITS', amount: 60000 }]);
});

test('an agent\'s won with sent_at is still refused; unit and a different currency together are an input slip', async () => {
  const c = await ctx();
  const id = `gbi-d-agent-${c.installationId}`;
  await upsertProgram(programFixture({ id, title: 'Agent Grant' }), 'file', NOW);
  assert.match((await track(c, { program_id: id, status: 'won', amount: 5, unit: 'credits', sent_at: '2026-11-10' })).agent_note, /submitted_by builder only/);
  assert.match((await track(c, { program_id: id, status: 'won', amount: 5, unit: 'credits', currency: 'USD', submitted_by: 'builder' })).agent_note, /unit or currency, not both/);
  assert.equal(await row(owner(c), id), undefined);
});
