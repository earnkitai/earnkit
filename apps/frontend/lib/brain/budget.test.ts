/**
 * Brain v2.0: every sample reply is inside its budget. `ALL_REQUIRED` makes a budget with no sample a failure.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { BUDGETS, overBudget, tokensOf, type BudgetName } from './budget';
import { SAMPLES, SAMPLE_RECORD } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());
export const ALL_REQUIRED = true;

test('tokensOf is characters over 3.5, rounded up', () => {
  assert.deepEqual([tokensOf(''), tokensOf('a'), tokensOf('a'.repeat(7)), tokensOf('a'.repeat(8)), tokensOf('a'.repeat(5250))], [0, 1, 2, 3, 1500]);
});

test('the budgets are the plan\'s', () => {
  assert.deepEqual(BUDGETS, {
    tool_list: { chars: 5250 },
    day: { chars: 3500 },
    setup_day: { chars: 4200 },
    report: { chars: 700 },
    steady_day: { chars: 5250, calls: 3 },
    nothing_due: { chars: 525, calls: 1 },
    record_read: { chars: 7000 },
    people_day: { chars: 3500 },
    people_record: { chars: 7000 },
    lanes_day: { chars: 3500 },
    lanes_day_worst: { chars: 3500 },
    lanes_record: { chars: 7000 },
    record_day: { chars: 4200 },
    kit_day: { chars: 3500 },
    idea_to_first_payment: { chars: 28000, calls: 15 },
  });
});

test('a reply padded past its budget, or sent in too many calls, is over', () => {
  assert.equal(overBudget('report', ['a'.repeat(700)]), null);
  assert.equal(overBudget('report', ['a'.repeat(701)]), 'report: 701 characters, the budget is 700.');
  assert.equal(overBudget('steady_day', ['a', 'b', 'c']), null);
  assert.equal(overBudget('steady_day', ['a', 'b', 'c', 'd']), 'steady_day: 4 calls, the budget is 3.');
  assert.equal(overBudget('steady_day', ['a'.repeat(5000), 'b'.repeat(251)]), 'steady_day: 5251 characters, the budget is 5250.');
});

test('every sample is inside its budget', { skip }, async () => {
  const names = Object.keys(BUDGETS) as BudgetName[];
  const sizes: Record<string, string> = {};
  for (const name of names) {
    const sample = SAMPLES[name];
    if (!sample) {
      assert.equal(ALL_REQUIRED, false, `${name} has no sample.`);
      continue;
    }
    const replies = await sample();
    assert.ok(replies.length > 0 && replies.every((r) => r.length > 0), `${name} gave an empty reply.`);
    assert.equal(overBudget(name, replies), null);
    const chars = replies.reduce((sum, r) => sum + r.length, 0);
    sizes[name] = `${chars} characters, ${tokensOf('a'.repeat(chars))} tokens, ${replies.length} call(s); budget ${BUDGETS[name].chars}`;
  }
  // Brain v2.3: a steady day carries the confirmed record once, and no order repeats it.
  const steady = JSON.parse((await SAMPLES.day!())[0]) as { record: unknown; orders: unknown[] };
  assert.deepEqual([steady.record, JSON.stringify(steady.orders).includes(SAMPLE_RECORD.name)], [SAMPLE_RECORD, false]);
  // Printed for the ledger.
  console.log('brain reply sizes', JSON.stringify(sizes, null, 1));
});
