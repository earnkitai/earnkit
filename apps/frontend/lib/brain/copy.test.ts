/**
 * Brain v2.0 task 4: the copy rules on every sample reply: no emoji, no em dash, and no "prevents" or "blocks" (the
 * brain records and refuses to record; it cannot stop an action).
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { copyProblem } from './budget';
import { SAMPLES } from './samples';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

test('copyProblem names the rule', () => {
  assert.equal(copyProblem('Draft a reply to every buyer message. 49.00 usd, once.'), null);
  assert.equal(copyProblem('A blocked order is fine.'), null);
  assert.equal(copyProblem('Money — then the rest.'), 'a dash that is not a hyphen');
  assert.equal(copyProblem('Sent \u{1F680}'), 'an emoji');
  assert.equal(copyProblem('The brain prevents a send.'), 'the word prevents');
  assert.equal(copyProblem('It Blocks the deploy.'), 'the word blocks');
});

test('every sample follows the copy rules', { skip }, async () => {
  for (const [name, sample] of Object.entries(SAMPLES)) for (const reply of await sample()) assert.equal(copyProblem(reply), null, name);
});
