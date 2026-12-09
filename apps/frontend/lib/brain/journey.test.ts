/**
 * Brain v2.0 task 17: the design's four targets, measured end to end with the real tools: idea to the first verified
 * payment over four dates (Stripe fixtures), a steady day, a day with nothing due, and every budget with a sample.
 * The test prints the table the ledger keeps.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { BUDGETS, overBudget, tokensOf, type BudgetName } from './budget';
import { SAMPLES, journey, steadyDay } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
// The replies are read as loose JSON here: each field asserted is named.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = Record<string, any>;
const chars = (replies: readonly unknown[]): number => replies.reduce((n: number, r) => n + JSON.stringify(r).length, 0);

test('idea to the first verified payment: four dates, 12 calls, inside 15 calls and 28,000 characters', { skip }, async () => {
  const { builderId, slug, replies } = await journey();
  for (const [i, r] of replies.entries()) assert.equal(isRefused(r), false, `call ${i + 1}: ${JSON.stringify(r)}`);
  assert.ok(replies.length <= BUDGETS.idea_to_first_payment.calls && chars(replies) <= BUDGETS.idea_to_first_payment.chars, `${replies.length} calls, ${chars(replies)} characters`);
  assert.equal(replies.length, 12);
  const [d1, r1, m1, d2, r2, d3, r3, t3, d4, r4, t4, record] = replies as Any[];
  // Date 1: the project starts in intake with its four orders and the founder's idea, once.
  assert.deepEqual([d1.created, d1.founder_says, d1.orders.map((o: { id: string }) => o.id)], [true, { idea: 'A bot team for solo founders' }, ['intake-researcher-demand', 'intake-cto-delivery-paragraph', 'intake-growth-count', 'intake-chief-card']]);
  // The results and the founder's three taps in one report; what the taps allow in the next.
  assert.deepEqual([r1.project.stage, r1.stored, r1.rejected, r1.events], ['intake', { taps: 3, results: 4 }, undefined, undefined]);
  assert.deepEqual([m1.project.stage, m1.events.map((e: { result: string }) => e.result)], ['validate', ['stored', 'stored', 'stored']]);
  // Date 2: the payment link is the one order left; the test payment is read in Stripe.
  assert.deepEqual([d2.day, d2.orders.map((o: { id: string }) => o.id)], ['2026-12-17', ['validate-cto-payment-link']]);
  assert.deepEqual([r2.events[0].result, r2.events[0].money.status, r2.come_back_at], ['stored', 'verified_test', '2026-12-18T08:45:00+05:30']);
  // Date 3: ready to sell. 15 drafts, then the tap: the batch is sent and the streak starts.
  assert.deepEqual([d3.orders.map((o: { id: string }) => o.id), d3.brief.needs_yes, d3.brief.money], [['sell-replies', 'sell-first'], ['batch'], { payments: 0, new: 0, test: 1 }]);
  assert.deepEqual([r3.stored, r3.needs_yes, r3.come_back_at], [{ results: 2, drafts: 15 }, ['batch'], undefined]);
  assert.deepEqual([t3.stored, t3.streak, t3.needs_yes, t3.come_back_at], [{ sent: 15, taps: 1 }, 1, undefined, '2026-12-19T08:45:00+05:30']);
  // Date 4: yesterday's batch shows as sent; the live payment is verified in Stripe and counts.
  assert.deepEqual([d4.brief.yesterday, d4.brief.streak, d4.held], [{ batch: 'sent', sent: 15, skipped: 0 }, 1, undefined]);
  assert.deepEqual([r4.stored, t4.stored, t4.streak], [{ results: 2, drafts: 17 }, { sent: 17, taps: 1 }, 2]);
  assert.deepEqual([t4.events[0].result, t4.events[0].money.status, t4.events[0].money.counts_as_proof], ['stored', 'verified', true]);
  assert.deepEqual([record.project.stage, record.money.payments, record.money.test, record.sends.sent, record.streak], ['validate', 1, 1, 32, 2]);
  const [row] = await sql()`SELECT first_send_at IS NOT NULL AS sent, stage FROM brain_projects WHERE builder_id = ${builderId} AND slug = ${slug}`;
  assert.deepEqual([row.sent, row.stage], [true, 'validate']);
});

test('a steady day is 3 calls inside 5,250 characters; a day with nothing due is 1 call inside 525', { skip }, async () => {
  const { replies } = await steadyDay();
  const [d, work, taps] = replies as Any[];
  assert.deepEqual([replies.length, chars(replies) <= BUDGETS.steady_day.chars], [3, true]);
  assert.deepEqual(work, { project: d.project, day: '2026-12-16', stored: { results: 4, drafts: 25 }, needs_yes: ['batch'], streak: 1 });
  assert.deepEqual(taps, { project: d.project, day: '2026-12-16', stored: { sent: 24, skipped: 1, taps: 1 }, streak: 2, come_back_at: '2026-12-17T08:45:00+05:30' });
  const nothing = await SAMPLES.nothing_due!();
  assert.deepEqual([nothing.length, nothing[0].length <= BUDGETS.nothing_due.chars, Object.keys(JSON.parse(nothing[0]))], [1, true, ['day', 'project', 'nothing_due', 'come_back_at']]);
});

test('every budget has a sample; the table for the ledger', { skip }, async () => {
  const rows: string[] = ['| Measure | Calls | Characters | Tokens | Budget |', '|---|---|---|---|---|'];
  for (const name of Object.keys(BUDGETS) as BudgetName[]) {
    const sample = SAMPLES[name];
    assert.ok(sample, `${name} has no sample.`);
    const replies = await sample();
    assert.equal(overBudget(name, replies), null);
    const n = replies.reduce((sum, r) => sum + r.length, 0);
    const budget: { chars: number; calls?: number } = BUDGETS[name];
    rows.push(`| ${name} | ${replies.length} | ${n} | ${tokensOf('a'.repeat(n))} | ${budget.chars} characters${budget.calls ? `, ${budget.calls} calls` : ''} |`);
  }
  console.log(`brain budget table\n${rows.join('\n')}`);
});
