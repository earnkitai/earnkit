/**
 * Brain v2.0: every sample reply is inside its budget. `ALL_REQUIRED` makes a budget with no sample a failure.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { BUDGETS, overBudget, tokensOf, type BudgetName } from './budget';
import { day, type DayReply } from './day';
import { MATERIALS } from './materials';
import { readRec } from './record';
import { LONG_RECORD, SAMPLES, SAMPLE_NOW, SAMPLE_RECORD, confirmed, seedLanes, seedPeopleDay, seedPerson, seedSteady, type Seeded } from './samples';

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

// Independent review, fix 2: the worst cases of its probes (review23 u and u2). Whatever is at its longest, a day
// reply is inside 3,500 characters: lanes wait, then the links are cut, then an order names fewer people. The
// orders that draft messages are in every one.
test('no day reply is over its budget: the longest promise, payment link, links, people and record, alone and together', { skip }, async () => {
  const set = (p: Seeded, columns: Record<string, unknown>) => sql()`UPDATE brain_projects SET ${sql()(columns as never)} WHERE id = ${p.id}`;
  const promise = (n: number) => 'A bot team set up on your idea.'.padEnd(n, ' longer');
  const sixLinks = () => sql().json(Object.fromEntries(MATERIALS.map((k) => [k, { url: `https://docs.example.com/${k}/`.padEnd(150, 'a'), host: 'docs.example.com', on: '2026-12-10', said: '2026-12-10' }])) as never);
  const longPeople = async (p: Seeded) => {
    await sql()`DELETE FROM brain_people WHERE project_id = ${p.id} AND status = 'approved'`;
    for (let i = 0; i < 10; i++) await seedPerson(p, `linkedin.com/in/${'n'.repeat(41)}-${i}`, { status: 'approved', source: 'linkedin', channel: 'linkedin' });
  };
  // A record of quotes: the longest a record may be as sent, as readRec takes it.
  const q = (n: number) => '"'.repeat(n);
  const quoted = readRec({ name: q(30), about: q(60), company: q(60), idea: q(80), buyers: [q(50), q(20)] });
  assert.equal(quoted.ok, true);
  const hindi = (n: number) => 'क'.repeat(n);
  const cases: Record<string, (p: Seeded) => Promise<unknown>> = {
    'the worst lanes day': async () => {},
    'promise 500': (p) => set(p, { promise: promise(500) }),
    'promise of 250 quotes': (p) => set(p, { promise: q(250) }),
    'payment link 300': (p) => set(p, { payment_link_url: 'https://buy.stripe.com/'.padEnd(300, 'a') }),
    'record of quotes': (p) => set(p, { record: sql().json(confirmed((quoted as { rec: typeof SAMPLE_RECORD }).rec) as never) }),
    'record in Devanagari': (p) => set(p, { record: sql().json(confirmed({ name: hindi(60), about: hindi(120), company: hindi(120), idea: hindi(160), buyers: [hindi(100), hindi(40)] }) as never) }),
    'six links of 150': (p) => set(p, { materials: sixLinks() }),
    '10 approved people with 60 character names': longPeople,
    'promise 500, payment link 300, 10 long people, six links': async (p) => { await set(p, { promise: promise(500), payment_link_url: 'https://buy.stripe.com/'.padEnd(300, 'a'), materials: sixLinks() }); await longPeople(p); },
    'no kit, promise 500': (p) => set(p, { materials: sql().json({} as never), promise: promise(500) }),
    'no kit, promise 500, 10 long people': async (p) => { await set(p, { materials: sql().json({} as never), promise: promise(500) }); await longPeople(p); },
  };
  const sizes: string[] = [];
  for (const base of ['steady', 'people'] as const) {
    for (const [name, change] of Object.entries(cases)) {
      const p = base === 'steady' ? await seedSteady() : await seedPeopleDay();
      await seedLanes(p, true);
      if (base === 'people') await set(p, { record: sql().json(confirmed(LONG_RECORD) as never) });
      await change(p);
      const d = (await day({ builderId: p.builderId, installationId: 1, now: SAMPLE_NOW }, { project: p.slug, usage_pct: 10 })) as DayReply;
      const n = JSON.stringify(d).length;
      sizes.push(`${base}, ${name}: ${n}`);
      assert.ok(n <= BUDGETS.day.chars, `${base}, ${name}: ${n}`);
      // The orders that draft messages are never left out, and each still names someone.
      const ids = d.orders!.map((o) => o.id);
      assert.ok(ids.includes('sell-replies') && ids.includes('sell-follow'), `${base}, ${name}: ${ids.join(' ')}`);
      // The same day again is inside the budget too.
      const again = JSON.stringify(await day({ builderId: p.builderId, installationId: 1, now: new Date(SAMPLE_NOW.getTime() + 3_600_000) }, { project: p.slug, usage_pct: 10 })).length;
      assert.ok(again <= BUDGETS.day.chars, `${base}, ${name}, again: ${again}`);
    }
  }
  console.log(`brain worst days\n${sizes.join('\n')}`);
});
