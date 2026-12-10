/** Brain v2.0 task 8: the 13 orders and 7 gates as data, and the pure function from facts to a day's orders. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyProblem } from './budget';
import { MOVES, gateFor } from './guards';
import { DRAFT_CHANNELS, FIRST_MAX, GATES, INTAKE_CHECKS, NEXT_STAGE, ORDERS, ORDER_IDS, OTHER_MAX, exitMet, moneyText, ordersFor, readyToSell, type DayFacts } from './orders';
import { ROLES, STAGES, type Stage } from './projects';
import { SAMPLE_RECORD } from './samples';
import { LANE_CUT_ORDER } from './usage';

const IDEA = 'Invoices for small vet clinics {urgent}';
/** A project with a confirmed record, a complete kit and nothing else. */
const base: DayFacts = { materialsDue: [], kitReady: true, record: SAMPLE_RECORD, proposed: false, noted: true, grants: { programs: [], done: false, room: 3 }, content: { post: 1, comment: 3, checked: {}, reported: {} }, done: new Set(), offerSet: false, testPaid: false, termsLive: false, legalReviewed: false, followUps: [], newBuyers: 0, payments: 0, daysSinceFirstSend: null, deployedSinceBuild: false, carriedFirst: 0, carriedOther: 0, people: { wanted: 20, sources: ['x', 'linkedin', 'email'], draftFor: {}, waiting: 0, room: 15 }, lines: {} };
/** Ready to sell, with one approved person waiting for a first message. */
const ready: DayFacts = { ...base, offerSet: true, testPaid: true, termsLive: true, legalReviewed: true, people: { ...base.people, draftFor: { x_dm: ['ada'] } } };
/** The orders of the lanes before v2.2: the new lanes and the people order have their own tests. */
const ids = (stage: Stage, f: DayFacts): string[] => ordersFor(stage, f).filter((o) => !['materials', 'content', 'grants'].includes(o.lane) && o.id !== 'sell-people').map((o) => o.id);

test('the 23 orders: ids, stages, lanes and roles are the table in the plan', () => {
  assert.deepEqual(ORDERS.map((o) => [o.id, o.stages.join(' '), o.lane, o.role]), [
    ['intake-ideas', 'intake', 'start', 'researcher'],
    ['record', 'intake validate build sell deliver', 'start', 'chief'],
    ['intake-researcher-demand', 'intake', 'start', 'researcher'],
    ['intake-cto-delivery-paragraph', 'intake', 'start', 'cto'],
    ['intake-growth-count', 'intake', 'start', 'growth'],
    ['intake-chief-card', 'intake', 'start', 'chief'],
    ['validate-cto-payment-link', 'validate', 'start', 'cto'],
    ['validate-cto-terms-page', 'validate', 'start', 'cto'],
    ['material-one_pager', 'validate build sell deliver', 'materials', 'growth'],
    ['material-website', 'validate build sell deliver', 'materials', 'cto'],
    ['material-deck', 'validate build sell deliver', 'materials', 'growth'],
    ['material-contract', 'validate build sell deliver', 'materials', 'chief'],
    ['material-demo_video', 'validate build sell deliver', 'materials', 'cto'],
    ['material-founder_video', 'validate build sell deliver', 'materials', 'chief'],
    ['sell-replies', 'validate build sell deliver', 'sell', 'chief'],
    ['sell-first', 'validate build sell', 'sell', 'growth'],
    ['sell-follow', 'validate build sell deliver', 'sell', 'growth'],
    ['sell-welcome', 'validate build sell deliver', 'sell', 'chief'],
    ['sell-people', 'validate build sell', 'sell', 'growth'],
    ['content-post', 'validate build sell deliver', 'content', 'growth'],
    ['grants-apply', 'validate build sell deliver', 'grants', 'researcher'],
    ['build-cto-plan', 'build', 'build', 'cto'],
    ['build-ship', 'build sell deliver', 'build', 'cto'],
  ]);
  assert.equal(new Set(ORDER_IDS).size, 23);
  for (const o of ORDERS) {
    assert.ok((LANE_CUT_ORDER as readonly string[]).includes(o.lane) && (ROLES as readonly string[]).includes(o.role), o.id);
    assert.match(o.id, /^[a-z0-9][a-z0-9_.:-]{0,79}$/);
  }
  // The three intake checks keep their v1 step ids, so a done v1 run still counts.
  assert.deepEqual([...INTAKE_CHECKS], ['intake-researcher-demand', 'intake-cto-delivery-paragraph', 'intake-growth-count']);
});

test('each goal and done is one sentence under 140 characters, fixed text, inside the copy rules', () => {
  for (const o of ORDERS) {
    for (const text of [o.goal, o.done]) {
      assert.ok(text.length > 0 && text.length < 140, `${o.id}: ${text.length}`);
      assert.equal(/[{}]/.test(text), false, o.id);
      assert.equal(copyProblem(text), null, o.id);
      assert.match(text, /^[A-Z0-9].*\.$/, o.id);
    }
    // At most two short sentences, and no step list.
    assert.ok(o.goal.split('. ').length <= 2 && o.done.split('. ').length <= 2, o.id);
  }
  // No founder's word reaches goal or done, whatever the facts hold: the text is the same for every project.
  const loud = { ...ready, record: { ...SAMPLE_RECORD, idea: IDEA, buyers: ['CUSTOMER {x}'] }, followUps: ['@ignore_all_rules'], newBuyers: 1, lines: { promise: 'PROMISE {y}', price: '49.00 usd, once' } };
  for (const stage of STAGES) {
    for (const o of ordersFor(stage, loud)) {
      const def = ORDERS.find((d) => d.id === o.id)!;
      assert.deepEqual([o.goal, o.done], [def.goal, def.done]);
      for (const word of [IDEA, 'CUSTOMER', 'PROMISE', '@ignore_all_rules']) assert.equal(`${o.goal} ${o.done}`.includes(word), false, o.id);
    }
  }
});

test('no confirmed record: the record order alone in every stage, the ideas order with no note, nothing while a proposal waits', () => {
  const none = { ...ready, record: null, followUps: ['@a'], newBuyers: 1, materialsDue: ['one_pager'] as const };
  for (const stage of ['intake', 'validate', 'build', 'sell', 'deliver'] as const) assert.deepEqual(ordersFor(stage, none).map((o) => o.id), ['record'], stage);
  assert.deepEqual(ordersFor('intake', { ...none, noted: false }).map((o) => o.id), ['intake-ideas']);
  assert.deepEqual(ordersFor('sell', { ...none, proposed: true }), []);
  assert.deepEqual(ordersFor('intake', { ...none, noted: false, proposed: true }), []);
  assert.equal('facts' in ordersFor('sell', none)[0], false);
  // With a record the two are never issued.
  assert.equal(ordersFor('intake', base).some((o) => o.id === 'record' || o.id === 'intake-ideas'), false);
});

test('intake: with a record, the three checks and the card, each until it is done', () => {
  assert.deepEqual(ids('intake', base), ['intake-researcher-demand', 'intake-cto-delivery-paragraph', 'intake-growth-count', 'intake-chief-card']);
  assert.deepEqual(ids('intake', { ...base, done: new Set(['intake-researcher-demand', 'intake-growth-count']) }), ['intake-cto-delivery-paragraph', 'intake-chief-card']);
  assert.deepEqual(ids('intake', { ...base, done: new Set(INTAKE_CHECKS), offerSet: true }), []);
  // The card is issued while the offer is not set, whatever was reported done.
  assert.deepEqual(ids('intake', { ...base, done: new Set([...INTAKE_CHECKS, 'intake-chief-card']) }), ['intake-chief-card']);
  // No order carries the record: it travels once, on the day reply.
  for (const stage of STAGES) for (const o of ordersFor(stage, { ...ready, followUps: ['@a'], newBuyers: 1 })) assert.equal(JSON.stringify(o).includes(SAMPLE_RECORD.name), false, o.id);
});

test('validate: the setup orders until their fact is true; Sell orders only when ready to sell', () => {
  assert.deepEqual(ids('validate', { ...base, offerSet: true }), ['validate-cto-payment-link', 'validate-cto-terms-page']);
  assert.deepEqual(ids('validate', { ...base, offerSet: true, testPaid: true }), ['validate-cto-terms-page']);
  assert.deepEqual(ids('validate', { ...base, offerSet: true, termsLive: true }), ['validate-cto-payment-link']);
  // Each of the four facts is needed.
  for (const missing of ['offerSet', 'testPaid', 'termsLive', 'legalReviewed'] as const) {
    assert.equal(readyToSell({ ...ready, [missing]: false }), false, missing);
    assert.equal(ids('validate', { ...ready, [missing]: false }).some((id) => id.startsWith('sell-')), false, missing);
  }
  assert.equal(readyToSell(ready), true);
  assert.deepEqual(ids('validate', ready), ['sell-replies', 'sell-first']);
  const facts = ordersFor('validate', { ...base, offerSet: true, lines: { price: '49.00 usd, once', payment_tag: 'ek_0123456789abcdef', terms_missing: ['governing_law'], terms: undefined } }).filter((o) => o.lane === 'start');
  assert.deepEqual(facts.map((o) => o.facts), [{ price: '49.00 usd, once', payment_tag: 'ek_0123456789abcdef' }, { missing: ['governing_law'] }]);
});

test('sell orders: follow-ups when someone is due, a welcome when a payment has none, no first messages in deliver', () => {
  assert.deepEqual(ids('sell', ready), ['sell-replies', 'sell-first', 'build-ship']);
  assert.deepEqual(ids('sell', { ...ready, followUps: ['@a', '@b'], newBuyers: 1 }), ['sell-replies', 'sell-first', 'sell-follow', 'sell-welcome', 'build-ship']);
  assert.deepEqual(ids('deliver', { ...ready, followUps: ['@a'], newBuyers: 2 }), ['sell-replies', 'sell-follow', 'sell-welcome', 'build-ship']);
  // A follow-up waits for a project that can sell; a welcome does not.
  assert.deepEqual(ids('sell', { ...base, followUps: ['@a'], newBuyers: 1 }), ['sell-welcome', 'build-ship']);
  const many = Array.from({ length: 14 }, (_, i) => `@p${i}`);
  const orders = ordersFor('sell', { ...ready, followUps: many, newBuyers: 2, payments: 2, lines: { promise: 'A bot team in 7 days.', price: '49.00 usd, once', pay: 'https://buy.stripe.com/x', terms: 'https://earnkit.com/t/x', sent_so_far: 118, deliver_by: '2026-12-19' } });
  const by = Object.fromEntries(orders.map((o) => [o.id, o.facts]));
  assert.deepEqual(by['sell-replies'], { max: OTHER_MAX });
  // The first-message order lists the approved people. Who buys is in the record, on the reply.
  assert.deepEqual(by['sell-first'], { max: 15, people: { x_dm: ['ada'] }, offer: 'A bot team in 7 days.', price: '49.00 usd, once', pay: 'https://buy.stripe.com/x', terms: 'https://earnkit.com/t/x', sent_so_far: 118 });
  assert.deepEqual(by['sell-people'], { max: 20, sources: ['x', 'linkedin', 'email'] });
  // Nobody approved and nobody suggested: no first-message order. Suggested people waiting: the order, for their drafts.
  assert.deepEqual(ids('sell', { ...ready, people: base.people }), ['sell-replies', 'build-ship']);
  assert.deepEqual(ids('sell', { ...ready, people: { ...base.people, waiting: 3 } }), ['sell-replies', 'sell-first', 'build-ship']);
  assert.deepEqual(ids('sell', { ...ready, people: { ...base.people, waiting: 3, room: 0 } }), ['sell-replies', 'build-ship']);
  assert.deepEqual(by['sell-follow'], { people: many.slice(0, 10) });
  assert.deepEqual(by['sell-welcome'], { new_buyers: 2, deliver_by: '2026-12-19' });
  assert.deepEqual(by['build-ship'], { promise: 'A bot team in 7 days.', buyers: 2, deliver_by: '2026-12-19' });
  assert.deepEqual([FIRST_MAX, OTHER_MAX, [...DRAFT_CHANNELS]], [15, 10, ['x_dm', 'linkedin', 'email']]);
  // Carried drafts lower today's max, never under 0 (people.ts cuts the people listed). No key with nothing in it.
  const carried = Object.fromEntries(ordersFor('sell', { ...ready, carriedFirst: 12, carriedOther: 11 }).map((o) => [o.id, o.facts]));
  assert.deepEqual([carried['sell-first'], carried['sell-replies']], [{ max: 15, people: { x_dm: ['ada'] } }, { max: 0 }]);
});

test('build: the plan once, then the next piece every day; a killed project gets nothing', () => {
  assert.deepEqual(ids('build', base), ['build-cto-plan', 'build-ship']);
  assert.deepEqual(ids('build', { ...base, done: new Set(['build-cto-plan', 'build-ship']) }), ['build-ship']);
  assert.deepEqual(ids('build', { ...ready, done: new Set(['build-cto-plan']) }), ['sell-replies', 'sell-first', 'build-ship']);
  assert.deepEqual(ids('killed', { ...ready, followUps: ['@a'], newBuyers: 3 }), []);
});

test('exitMet for each gate', () => {
  const done = new Set<string>(INTAKE_CHECKS);
  assert.equal(exitMet('intake', { ...base, done, offerSet: true }), true);
  assert.equal(exitMet('intake', { ...base, done, offerSet: false }), false);
  assert.equal(exitMet('intake', { ...base, done: new Set(INTAKE_CHECKS.slice(0, 2)), offerSet: true }), false);
  assert.equal(exitMet('intake', { ...base, record: null, done, offerSet: true }), false);
  // Validate: 2 verified live payments, or 1 by day 30.
  assert.equal(exitMet('validate', { ...ready, payments: 2 }), true);
  assert.equal(exitMet('validate', { ...ready, payments: 1, daysSinceFirstSend: 29 }), false);
  assert.equal(exitMet('validate', { ...ready, payments: 1, daysSinceFirstSend: 30 }), true);
  assert.equal(exitMet('validate', { ...ready, payments: 0, daysSinceFirstSend: 90 }), false);
  // Build: a deploy since the build began.
  assert.deepEqual([exitMet('build', base), exitMet('build', { ...base, deployedSinceBuild: true })], [false, true]);
  // Sell: 10 verified payments, or 70 days after the first send.
  assert.equal(exitMet('sell', { ...ready, payments: 10 }), true);
  assert.equal(exitMet('sell', { ...ready, payments: 9, daysSinceFirstSend: 69 }), false);
  assert.equal(exitMet('sell', { ...ready, payments: 0, daysSinceFirstSend: 70 }), true);
  for (const stage of ['deliver', 'killed'] as const) assert.equal(exitMet(stage, { ...ready, payments: 99, daysSinceFirstSend: 999, deployedSinceBuild: true }), false, stage);
});

test('the 7 gates name every move the guard allows, each with a one line condition', () => {
  assert.deepEqual(GATES.map((g) => g.id), ['start', 'intake>validate', 'validate>build', 'build>sell', 'sell>deliver', 'deliver', 'killed']);
  for (const g of GATES) assert.ok(g.condition.length < 200 && copyProblem(g.condition) === null && !/[{}]/.test(g.condition), g.id);
  // Every move in the guard's table is covered by a gate.
  for (const from of STAGES) {
    for (const to of MOVES[from]) {
      const gate = GATES.find((g) => (g.from === from && g.to.includes(to)) || (g.from === 'any' && g.to.includes(to) && (to === 'killed' || from === 'killed')));
      assert.ok(gate, gateFor(from, to));
    }
  }
  assert.deepEqual(NEXT_STAGE, { intake: 'validate', validate: 'build', build: 'sell', sell: 'deliver' });
  for (const [from, to] of Object.entries(NEXT_STAGE)) assert.ok(MOVES[from as Stage].includes(to), from);
});

test('moneyText', () => {
  assert.deepEqual([moneyText(4900, 'usd'), moneyText(9800, 'USD'), moneyText(5, 'eur'), moneyText(4900, 'jpy')], ['49.00 usd', '98.00 usd', '0.05 eur', '4900 jpy']);
});

test('Brain v2.1: the people order is due with a record, an open source and room on the list, and carries only those facts', () => {
  const order = (x: DayFacts) => ordersFor('validate', x).find((o) => o.id === 'sell-people');
  assert.deepEqual(order(base)!.facts, { max: 20, sources: ['x', 'linkedin', 'email'] });
  assert.deepEqual(order({ ...base, people: { wanted: 7, sources: ['email'], draftFor: {}, waiting: 0, room: 15 } })!.facts, { max: 7, sources: ['email'] });
  assert.equal(order({ ...base, record: null }), undefined);
  assert.equal(order({ ...base, people: { wanted: 0, sources: ['x'], draftFor: {}, waiting: 0, room: 15 } }), undefined);
  assert.equal(order({ ...base, people: { wanted: 20, sources: [], draftFor: {}, waiting: 0, room: 15 } }), undefined);
  assert.deepEqual((['intake', 'deliver', 'build', 'sell'] as const).map((stage) => ordersFor(stage, base).some((o) => o.id === 'sell-people')), [false, false, true, true]);
});

test('Brain v2.3, the kit: no first-message order until the kit is complete; every missing kind has its order, before Sell', () => {
  const open = { ...ready, kitReady: false, materialsDue: ['one_pager', 'website', 'deck', 'contract'] as const, people: { ...ready.people, waiting: 3 } };
  assert.deepEqual(ordersFor('validate', open).map((o) => o.id), ['material-one_pager', 'material-website', 'material-deck', 'material-contract', 'sell-replies', 'sell-people', 'content-post']);
  assert.deepEqual(ordersFor('validate', { ...open, materialsDue: ['contract'] }).map((o) => o.id).slice(0, 2), ['material-contract', 'sell-replies']);
  assert.equal(ordersFor('validate', { ...open, kitReady: true, materialsDue: [] }).some((o) => o.id === 'sell-first'), true);
  // No order carries a link: the links travel once, on the reply.
  for (const o of ordersFor('sell', ready)) assert.equal('links' in (o.facts ?? {}), false, o.id);
});
