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
import { recId } from './record';
import { SAMPLE_RECORD, SAMPLES, journey, steadyDay, coreOrders } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
// The replies are read as loose JSON here: each field asserted is named.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = Record<string, any>;
const chars = (replies: readonly unknown[]): number => replies.reduce((n: number, r) => n + JSON.stringify(r).length, 0);

test('idea to the first verified payment: four dates, 14 calls, inside 15 calls and 28,000 characters', { skip }, async () => {
  const { builderId, slug, replies } = await journey();
  for (const [i, r] of replies.entries()) assert.equal(isRefused(r), false, `call ${i + 1}: ${JSON.stringify(r)}`);
  assert.ok(replies.length <= BUDGETS.idea_to_first_payment.calls && chars(replies) <= BUDGETS.idea_to_first_payment.chars, `${replies.length} calls, ${chars(replies)} characters`);
  assert.equal(replies.length, 14);
  const [d0, r0, s0, y0, d1, r1, m1, d2, r2, d3, r3, p3, t3, record] = replies as Any[];
  const ids = (d: Any): string[] => coreOrders(d.orders as { id: string; lane: string }[]).map((o) => o.id);
  // Date 1: the project starts in intake. The idea is a note and is in no reply; the one order is the record.
  assert.deepEqual([d0.created, ids(d0), d0.record, JSON.stringify(replies).includes('"A bot team for solo founders"')], [true, ['record'], undefined, false]);
  // Chief proposes the record; the next day call shows it as a claim; the founder's yes confirms it.
  assert.deepEqual([r0.stored, r0.events[0].result], [{ results: 1 }, 'stored']);
  assert.deepEqual([s0.brief.record_proposed, s0.brief.needs_yes, s0.orders, s0.record], [{ id: recId(SAMPLE_RECORD), ...SAMPLE_RECORD }, ['record'], undefined, undefined]);
  assert.deepEqual([y0.stored, y0.show_to_builder], [{ taps: 1 }, 'The record is confirmed.']);
  // Date 2: the four intake orders, with the confirmed record once on the reply.
  assert.deepEqual([d1.created, d1.record, ids(d1)], [undefined, SAMPLE_RECORD, ['intake-researcher-demand', 'intake-cto-delivery-paragraph', 'intake-growth-count', 'intake-chief-card']]);
  // The results and the founder's three taps in one report; what the taps allow in the next.
  assert.deepEqual([r1.project.stage, r1.stored, r1.rejected, r1.events], ['intake', { taps: 3, results: 4 }, undefined, undefined]);
  assert.deepEqual([m1.project.stage, m1.events.map((e: { result: string }) => e.result)], ['validate', ['stored', 'stored', 'stored']]);
  // Date 3: the payment link, the people order, and the sales kit, ordered before any message. The brief says
  // why there is no outreach yet. The test payment is read in Stripe and the four links are reported.
  assert.deepEqual([d2.day, ids(d2), d2.brief.needs_yes], ['2026-12-17', ['validate-cto-payment-link', 'sell-people'], ['batch']]);
  assert.deepEqual([d2.orders.filter((o: Any) => o.lane === 'materials').map((o: Any) => o.id), d2.brief.kit], [['material-one_pager', 'material-website'], 'No outreach yet: the one-pager and the page are not ready.']);
  assert.deepEqual([r2.stored, r2.events.map((e: Any) => e.result), r2.events[0].money.status, r2.come_back_at], [{ results: d2.orders.length, people: 20 }, Array(3).fill('stored'), 'verified_test', '2026-12-18T08:45:00+05:30']);
  // Date 4: the kit is complete and the project is ready to sell.
  assert.deepEqual([d3.brief.kit, Object.keys(d3.links), d3.brief.materials_new.length], [undefined, ['one_pager', 'website'], 2]);
  // The deck is asked for next, one material a day, and holds no message.
  assert.deepEqual(d3.orders.filter((o: Any) => o.lane === 'materials').map((o: Any) => o.id), ['material-deck']);
  // The brief shows the suggested people, warm first, and the first-message order is issued
  // for them: a draft waits with each person shown.
  const shown = d3.brief.people.suggested.warm.length;
  assert.deepEqual([ids(d3), d3.brief.needs_yes, d3.brief.money, d3.brief.people.suggested.cold, d3.brief.people.more], [['sell-replies', 'sell-first', 'sell-people'], ['people', 'batch'], { payments: 0, new: 0, test: 1 }, undefined, 20 - shown]);
  assert.ok(shown >= 8 && shown <= 10, String(shown));
  assert.deepEqual([d3.orders[1].facts.max, d3.orders[1].facts.people], [10, undefined]);
  assert.deepEqual([r3.stored, r3.rejected, r3.needs_yes], [{ results: d3.orders.length, drafts: shown }, undefined, ['batch']]);
  // The founder's one answer in two reports: who he approved, then the batch he sent. The live payment is verified
  // in Stripe and matched to the person it is from.
  assert.deepEqual([p3.stored, p3.rejected], [{ approved: shown, taps: 1 }, undefined]);
  assert.deepEqual([t3.stored, t3.streak, t3.rejected], [{ sent: shown, taps: 1 }, 1, undefined]);
  assert.deepEqual(t3.events.map((e: Any) => [e.type, e.result, e.money?.status, e.money?.counts_as_proof]), [['payment_reported', 'stored', 'verified', true], ['person_status', 'stored', undefined, undefined]]);
  assert.deepEqual([record.project.stage, record.money.payments, record.money.test, record.sends.sent, record.streak], ['validate', 1, 1, shown, 1]);
  assert.deepEqual([record.people.counts.sent, record.people.counts.paid, record.people.list.paid.map((x: Any) => x.person), record.gates.people], [shown, 1, ['person_3'], undefined]);
  const [row] = await sql()`SELECT first_send_at IS NOT NULL AS sent, stage FROM brain_projects WHERE builder_id = ${builderId} AND slug = ${slug}`;
  assert.deepEqual([row.sent, row.stage], [true, 'validate']);
});

test('a steady day is 3 calls inside 5,250 characters; a day with nothing due is 1 call inside 525', { skip }, async () => {
  const { replies } = await steadyDay();
  const [d, work, taps] = replies as Any[];
  assert.deepEqual([replies.length, chars(replies) <= BUDGETS.steady_day.chars], [3, true]);
  assert.deepEqual(work, { project: d.project, day: '2026-12-16', stored: { results: d.orders.length, drafts: 25 }, needs_yes: ['batch'], streak: 1 });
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
