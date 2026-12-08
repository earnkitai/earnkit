/**
 * v3.9.5 (#159): the draft check's number rule (draft-numbers.ts), pinned on the Solo Founders run's draft. A number
 * passes for a named rule or is flagged with its rule and reason; EarnKit's own stamps are not record facts; identity
 * facts are the builder's word (builder_stated, never verified); traction figures still need proof or a record fact.
 */
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDraft, type DraftCheck } from './draft-check';
import { genericProgramOf } from './program-resolve';
import { EMPTY_RECORD, type BuilderRecord } from './record';
import { proofId, type ProofItem } from './proof';
import { NUMBER_REASON, choiceLike, dropCodes, optionMatch, recordFacts, tractionContext } from './draft-numbers';
import { programFixture } from '../v5/fixtures/program';
import { FieldOptions } from './drafts';

const NOW = new Date('2026-12-08T09:00:00Z');
const saved = process.env.EARNKIT_FLAGS;
beforeEach(() => {
  process.env.EARNKIT_FLAGS = 'draft_check';
});
afterEach(() => {
  if (saved === undefined) delete process.env.EARNKIT_FLAGS;
  else process.env.EARNKIT_FLAGS = saved;
});

/** The Solo Founders run's record: a name, set by the agent at 2026-12-07T18:44:05 (the stamp that once passed 44 and 5). */
const STAMPED: BuilderRecord = {
  ...EMPTY_RECORD,
  person: { ...EMPTY_RECORD.person, name: 'Jenil Thakker' },
  meta: { 'person.name': { set_at: '2026-12-07T18:44:05.123Z', set_by: 'agent' } },
} as BuilderRecord;
const SOLO = genericProgramOf({ id: 'private-solo-founders-program', title: 'Solo Founders Program', url: 'https://solofounders.com/program' }, NOW);
const generic = (fields: Record<string, string>, record: BuilderRecord = STAMPED, extra: Partial<Parameters<typeof checkDraft>[3]> = {}) =>
  checkDraft(SOLO, fields, record, { now: NOW, generic: true, ...extra });
const flagged = (c: DraftCheck) => c.problems.filter((p) => p.kind === 'unsupported_number').map((p) => `${p.field}:${p.detail}:${p.rule}${p.claim ? `:${p.claim}` : ''}`);
const identity = (c: DraftCheck) => c.traction.filter((t) => t.kind === 'identity_fact').map((t) => `${t.field}:${t.value}:${t.rule}`);
const rules = (c: DraftCheck) => (c.accepted ?? []).map((a) => `${a.field}:${a.value}:${a.rule}${a.source ? `:${a.source}` : ''}`);

test('1: the Solo Founders draft: identity facts pass and say why; the traction figures are flagged with their reason', () => {
  const c = generic({
    applying_for: '3 Month Program + Community',
    age: 'I am 44 years old.',
    equity: 'I own 72%, my co-founder holds 23% and the option pool is 5%.',
    raised: 'We raised $150K on a SAFE.',
    visa: 'O-1 visa, valid until 2028.',
    traction: 'We have 1,200 users and saw 10x growth.',
  });
  assert.deepEqual(flagged(c), ['traction:1,200:traction_unproven:users', 'traction:10:traction_unproven:growth']);
  assert.deepEqual(identity(c), ['age:44:dates', 'equity:72%:ownership', 'equity:23%:ownership', 'equity:5%:ownership', 'raised:$150K:funding', 'visa:2028:visa']);
  assert.ok(c.traction.every((t) => t.label === 'builder_stated'), 'never verified');
  assert.deepEqual(rules(c)[0], 'applying_for:3:choice_like');
  const users = c.problems.find((p) => p.detail === '1,200')!;
  assert.equal(users.reason, 'looks like a traction figure (users) with no matching proof or record fact; add a proof item or record it, or remove it');
  // Backward compatible: the kind, field and detail as before; rule, claim and reason are added.
  assert.deepEqual({ kind: users.kind, field: users.field, detail: users.detail }, { kind: 'unsupported_number', field: 'traction', detail: '1,200' });
});

test('1: a number that matched only a digit group of a stamp is no longer a record fact', () => {
  assert.ok(!recordFacts(STAMPED).has(44) && !recordFacts(STAMPED).has(5), 'meta.*.set_at is a stamp, policy.max_per_night a setting');
  const proj = { ...EMPTY_RECORD, projects: [{ id: 'p', name: 'P', last_tier: { read_at: '2026-12-07T18:44:05Z', usage: '44 weekly users' } }] } as unknown as BuilderRecord;
  const facts = recordFacts(proj);
  assert.ok(facts.has(44), 'the usage line is a fact');
  assert.ok(!facts.has(18) && !facts.has(5), 'last_tier.read_at is a stamp');
  const bare = generic({ note: 'I build for 44 hours, then rest.' });
  assert.deepEqual(flagged(bare), ['note:44:no_context']);
  assert.equal(bare.problems[0].reason, NUMBER_REASON.no_context);
  // A fact the builder recorded still supports the number.
  const withWaitlist = { ...STAMPED, traction: { ...EMPTY_RECORD.traction, waitlist: 300 } } as BuilderRecord;
  assert.deepEqual(generic({ t: 'We have 300 on the waitlist.' }, withWaitlist).traction, [{ field: 't', value: '300', label: 'builder_stated' }]);
});

test('2-3: ownership and funding facts are identity facts; a raise must be the builder\'s own', () => {
  assert.deepEqual(identity(generic({ e: 'I own 72%.' })), ['e:72%:ownership']);
  assert.deepEqual(identity(generic({ e: '23% held by my co-founder.' })), ['e:23%:ownership']);
  assert.deepEqual(identity(generic({ e: '5% option pool.' })), ['e:5%:ownership']);
  assert.deepEqual(identity(generic({ r: '$150K raised on a SAFE.' })), ['r:$150K:funding']);
  assert.deepEqual(identity(generic({ r: 'A $150K valuation cap.' })), ['r:$150K:funding']);
  assert.deepEqual(identity(generic({ r: 'Cap table: $150K from angels.' })), ['r:$150K:funding'], 'a money amount from angels is funding');
  assert.deepEqual(identity(generic({ r: 'We raised $150K at a $3M valuation.' })), ['r:$150K:funding', 'r:$3M:funding']);
  // 8: someone else's raise is not the builder's identity fact.
  assert.deepEqual(flagged(generic({ r: 'Our customers raised $150K.' })), ['r:$150K:traction_unproven:users'], 'customers bind it as traction (review B3)');
  assert.deepEqual(flagged(generic({ r: 'Our partner raised $150K.' })), ['r:$150K:no_context']);
});

test('4: visa years and codes; the code list is a list, not a pattern', () => {
  assert.deepEqual(identity(generic({ v: 'Valid until 2028.' })), ['v:2028:visa']);
  for (const code of ['O-1', 'O-1A', 'H-1B', 'EB-1A', 'I-140', 'F-1'])
    assert.equal(dropCodes(`I hold an ${code} visa`).includes(code.split('-')[1]), false, code);
  assert.match(dropCodes('a top-1 finish'), /1/);
  assert.deepEqual(flagged(generic({ v: 'We were a top-3 team.' })), ['v:3:no_context']);
});

test('5-6: ages and spans are dates; an option pool is ownership; growth is traction', () => {
  assert.deepEqual(identity(generic({ a: 'I am 44 years old and have 8 years of experience.' })), ['a:44:dates', 'a:8:dates']);
  // Review B3: the draft's key is the agent's word, never read as identity context; a form's own label is.
  assert.deepEqual(flagged(generic({ age: '44' })), ['age:44:no_context'], 'the key is not read');
  const ageForm = genericProgramOf({ id: 'private-age', title: 'Age Form', url: 'https://age.example.org' }, NOW, [{ key: 'age', label: 'Your age', type: 'text', required: false, from: 'builder', kind: 'other' }]);
  assert.deepEqual(identity(checkDraft(ageForm, { age: '44' }, STAMPED, { now: NOW, generic: true, live_form: { read_at: NOW.toISOString(), complete: true } })), ['age:44:dates'], 'the live form\'s label asks the age');
  assert.deepEqual(flagged(generic({ answer: '44' })), ['answer:44:no_context'], 'a lone number names nothing');
  assert.deepEqual(identity(generic({ e: 'The option pool is 5%.' })), ['e:5%:ownership']);
  assert.deepEqual(flagged(generic({ g: 'We saw 5% growth.' })), ['g:5%:traction_unproven:growth']);
});

test('7: traction words bound to the number win over identity words in the sentence', () => {
  assert.deepEqual(flagged(generic({ t: 'We raised $150K and hit $150K MRR.' })), ['t:$150K:traction_unproven:revenue'], 'the raise passes, the MRR does not');
  assert.deepEqual(flagged(generic({ t: 'We own the market: 72% growth.' })), ['t:72%:traction_unproven:growth']);
  assert.deepEqual(flagged(generic({ t: 'Revenue grew 23% MoM.' })), ['t:23%:traction_unproven:growth']);
  assert.deepEqual(flagged(generic({ t: 'We raised our revenue to $150K.' })), ['t:$150K:traction_unproven:revenue']);
  assert.equal(tractionContext('I own 72% of it', 6, 9), null);
  assert.equal(tractionContext('10x growth', 0, 2), 'growth');
});

test('9-10: unproven users are flagged; a proof item labels them; unproven_claim still runs; years pass, "2026 users" does not', () => {
  assert.deepEqual(flagged(generic({ t: 'We have 1,200 users.' })), ['t:1,200:traction_unproven:users']);
  process.env.EARNKIT_FLAGS = 'draft_check,proof_first';
  const p = { kind: 'users', claim: '1,200 users', value: 1200, source_url: 'https://stats.example.org' } as const;
  const item: ProofItem = { ...p, id: proofId(p), how_known: 'agent_collected', set_at: NOW.toISOString() } as ProofItem;
  const proved = generic({ t: 'We have 1,200 users.' }, { ...STAMPED, proof: [item] } as BuilderRecord);
  assert.deepEqual(flagged(proved), []);
  assert.equal(proved.traction[0].label, 'agent_collected');
  const unproved = generic({ t: 'We have 1,200 users.' });
  assert.ok(unproved.problems.some((x) => x.kind === 'unproven_claim'), 'proof-first unchanged');
  process.env.EARNKIT_FLAGS = 'draft_check';
  assert.deepEqual(flagged(generic({ t: 'We saw 10x growth.' })), ['t:10:traction_unproven:growth']);
  assert.deepEqual(rules(generic({ t: 'In 2025 we shipped v2, and the next one lands in Feb 2027.' })), ['t:2025:year', 't:2027:year']);
  assert.deepEqual(flagged(generic({ t: 'We reached 2026 users.' })), ['t:2026:traction_unproven:users']);
});

const OPTION_PROGRAM = programFixture({
  id: 'opt-grant', title: 'Orbit Builder Grants', organizer: 'Orbit Labs',
  submission_requirements: [
    { key: 'track', label: 'Which track?', type: 'choice', required: true, from: 'builder', kind: 'other', todo: 'a track', options: ['3 Month Program + Community', 'Solo Founders Community', '1-10 seats'] },
    { key: 'housing', label: 'Housing ($1,500/month)', type: 'text', required: false, from: 'builder', kind: 'other' },
    { key: 'pitch', label: 'Pitch', type: 'text', required: false, from: 'project', kind: 'one_liner' },
  ] as never,
});
const catalog = (fields: Record<string, string>, extra: Partial<Parameters<typeof checkDraft>[3]> = {}) => checkDraft(OPTION_PROGRAM, { pitch: 'Orbit', ...fields }, STAMPED, { now: NOW, ...extra });

test('11: option text: whole answers fold case, spaces and dashes; multi-choice; a number in an option; a sentence is no match', () => {
  assert.deepEqual(optionMatch('  3 month program + COMMUNITY. ', ['3 Month Program + Community']), ['3 Month Program + Community']);
  assert.deepEqual(optionMatch('1 – 10 seats', ['1-10 seats']), ['1-10 seats']);
  assert.deepEqual(optionMatch('Solo Founders Community, 3 Month Program + Community', ['3 Month Program + Community', 'Solo Founders Community']), ['Solo Founders Community', '3 Month Program + Community']);
  assert.equal(optionMatch('I want the 3 Month Program + Community please', ['3 Month Program + Community']), null);
  assert.deepEqual(rules(catalog({ track: '3 month program + community' })), ['track:3:option_text:catalog']);
  assert.deepEqual(rules(catalog({ track: 'We pick 3 seats' })), ['track:3:option_text:catalog'], 'a number inside an option (v3.8)');
  assert.deepEqual(rules(catalog({ housing: 'Yes, the $1,500 room.' })), ['housing:$1,500:question_text']);
  assert.deepEqual(flagged(catalog({ housing: 'Yes, the 1,500 room.' })), ['housing:1,500:no_context'], 'the question\'s figure is money');
  assert.deepEqual(rules(checkDraft(OPTION_PROGRAM, { track: '3 Month Program + Community' }, STAMPED, { now: NOW, live_form: { read_at: NOW.toISOString(), complete: true } })).slice(0, 1), ['track:3:option_text:live_form']);
});

test('12: field_options: whole matches only, source agent; ignored where the program has options; bounded', () => {
  const opts = { applying_for: ['3 Month Program + Community', 'Solo Founders Community'] };
  assert.deepEqual(rules(generic({ applying_for: '3 Month Program + Community' }, STAMPED, { field_options: opts })), ['applying_for:3:option_text:agent']);
  assert.deepEqual(flagged(generic({ t: 'We have 1,200 users today.' }, STAMPED, { field_options: { t: ['1,200 users'] } })), ['t:1,200:traction_unproven:users']);
  // The program's own options win: the agent's list for that key is not read.
  assert.deepEqual(flagged(catalog({ track: '99 bottles' }, { field_options: { track: ['99 bottles'] } })), ['track:99:no_context']);
  assert.equal(FieldOptions.safeParse({ a: Array(51).fill('x') }).success, false);
  assert.equal(FieldOptions.safeParse({ a: ['x'.repeat(121)] }).success, false);
  assert.equal(FieldOptions.safeParse(Object.fromEntries(Array.from({ length: 61 }, (_, i) => [`k${i}`, ['x']]))).success, false);
  assert.equal(FieldOptions.safeParse({ 'Bad Key': ['x'] }).success, false);
});

test('13: choice_like passes a bare small integer in a short label-like answer only', () => {
  for (const a of ['3 Month Program + Community', 'Cohort 12', '18-24 months']) assert.equal(choiceLike(a), true, a);
  for (const a of ['I want the 3 month one.', 'x'.repeat(61), 'We are 3 founders. We ship.', '42']) assert.equal(choiceLike(a), false, a);
  assert.deepEqual(rules(generic({ c: 'Cohort 12' })), ['c:12:choice_like']);
  assert.deepEqual(flagged(generic({ c: '3 customers' })), ['c:3:traction_unproven:users']);
  assert.deepEqual(flagged(generic({ c: '$3 Program' })), ['c:$3:no_context']);
  assert.deepEqual(flagged(generic({ c: '3% Program' })), ['c:3%:no_context']);
  assert.deepEqual(flagged(generic({ c: 'I want the 3 month one.' })), [], 'a span after the number is a date');
  assert.deepEqual(flagged(generic({ c: 'I want the 3 one.' })), ['c:3:no_context']);
  // With options known (catalog), a non-option is never choice-like.
  assert.deepEqual(flagged(catalog({ track: 'Cohort 12' })), ['track:12:no_context']);
});

test('15: phone numbers and visa codes are not read; ids and addresses are contact facts', () => {
  assert.deepEqual(flagged(generic({ c: 'Call me on +1 415 555 0100 or (415) 555-0100.' })), []);
  assert.deepEqual(identity(generic({ c: 'Our EIN is 12-3456789, filed in Delaware.' })), ['c:12:contact_id', 'c:3456789:contact_id']);
  assert.deepEqual(identity(generic({ c: 'We are at 500 Howard St, Suite 400.' })), ['c:500:contact_id', 'c:400:contact_id']);
  assert.deepEqual(flagged(generic({ zip: '94107 is where we work from' })), ['zip:94107:no_context'], 'the key is not read (review B3)');
  assert.deepEqual(identity(generic({ a: 'Zip code 94107.' })), ['a:94107:contact_id']);
});

test('team counts in prose are identity facts; "people" only in a team sentence', () => {
  assert.deepEqual(identity(generic({ t: 'We are a team of 4 engineers.' })), ['t:4:team']);
  assert.deepEqual(identity(generic({ t: 'We are 3 people, all full-time.' })), ['t:3:team']);
  assert.deepEqual(flagged(generic({ t: 'Over 1,200 people use it.' })), ['t:1,200:no_context']);
});

test('accepted is capped at 40 with the rest counted', () => {
  const many = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`y${i}`, `In ${1950 + i} we started.`]));
  const c = generic(many);
  assert.equal(c.accepted?.length, 40);
  assert.equal(c.accepted_more, 5);
});

/** v3.9.5 review B3: traction wording that identity, choice, year, phone or key rules once passed. Each is flagged. */
const MUST_FLAG: [string, string, string?][] = [
  ['t', 'Users we own: 1,200'],
  ['t', 'Our own userbase: 1,200'],
  ['t', '1,200 of our own active users'],
  ['t', 'We own 72% of the market'],
  ['t', 'We raised retention by 23%'],
  ['t', 'We raised prices 20%'],
  ['t', 'We raised our monthly recurring run-rate to $150K'],
  ['t', '$150K in monthly recurring revenue since June'],
  ['t', '1,200 registered accounts'],
  ['t', '1,200 teams joined'],
  ['t', 'As of today we serve 1,200 teams'],
  ['t', '40% month-over-month'],
  ['t', '72% year over year'],
  ['t', 'We have 1,200 developers building on us'],
  ['t', 'Used by 5,000 engineers'],
  ['t', 'Our mobile app has 50,000 weekly actives'],
  ['t', '1,200 people opt in weekly'],
  ['ownership_notes', '1,200 teams, 50,000 requests daily'],
  ['t', '+2500000 downloads'],
  ['t', 'Revenue (2024) 150 000 USD', '150'],
  ['t', '850 teams onboarded'],
  ['t', '2000 daily actives'],
  ['t', 'We served 2048 teams'],
  // Review round 2: a 'we are' or 'team' word elsewhere in the sentence, opt, closed, share, hold, address, mobile, a
  // +digits run before a plural noun, or a year-shaped count before one.
  ['t', "We're used by 5,000 engineers"],
  ['t', 'We are trusted by 12,000 developers'],
  ['t', 'Our team serves 5,000 developers'],
  ['t', 'team of 4 with 9,000 members', '9,000'],
  ['t', 'We got 1,200 opt-ins'],
  ['t', 'We closed $150K in contracts'],
  ['t', 'We closed $150K in pilots this quarter'],
  ['t', 'Our share is 40%'],
  ['t', 'We hold 40% share in Germany'],
  ['t', 'We address 5,000 SMBs'],
  ['t', '2000 startups use us'],
  ['t', 'We reached +1 000 000 downloads', '1'],
  ['t', 'Our mobile app has +2500000 downloads'],
];

test('v3.9.5 review B3: traction wording is flagged whatever identity, choice, year, phone or key words sit near it', () => {
  for (const [key, text, must] of MUST_FLAG) {
    const c = generic({ [key]: text });
    const nums = [...dropCodes(text).matchAll(/\$?\b\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s?(?:k|m|b|K|M|B)\b|%)?/g)].map((m) => m[0].trim());
    const out = c.problems.filter((p) => p.kind === 'unsupported_number').map((p) => p.detail);
    for (const n of must ? [must] : nums) assert.ok(out.includes(n), `${text}: ${n} not flagged (flagged ${out.join(', ') || 'nothing'}; accepted ${rules(c).join(', ')})`);
    assert.ok(c.problems.filter((p) => p.kind === 'unsupported_number').every((p) => p.rule === 'traction_unproven'), `${text}: ${flagged(c).join(', ')}`);
    assert.equal(c.pass, false, text);
  }
});

test('v3.9.5 review B3: identity and option facts still pass, each for its rule', () => {
  const passes: [string, string[]][] = [
    ['I own 72% of EarnKit Inc', ['72%:ownership']],
    ['cap table: me 72%, co-founder 23%, ESOP 5%', ['72%:ownership', '23%:ownership', '5%:ownership']],
    ['We raised $150K on a SAFE at a $5M cap', ['$150K:funding', '$5M:funding']],
    ['A pre-seed of $150K', ['$150K:funding']],
    ['O-1 visa valid until 2028', ['2028:visa']],
    ['Incorporated in Delaware in 2024', ['2024:dates']],
    ['I have 5 years of experience.', ['5:dates']],
    ["I'm 29", ['29:dates']],
  ];
  for (const [text, want] of passes) {
    const c = generic({ a: text });
    assert.deepEqual(flagged(c), [], text);
    assert.deepEqual(identity(c).map((x) => x.replace(/^a:/, '')), want, text);
  }
  // The answer to a field whose option it is: the live form's and the catalog's.
  const live = genericProgramOf({ id: 'private-solo', title: 'Solo', url: 'https://solo.example.org' }, NOW, [{ key: 'applying_for', label: 'What are you applying for?', type: 'choice', required: true, from: 'builder', kind: 'other', options: ['3 Month Program + Community', 'Solo Founders Community'] }]);
  assert.deepEqual(rules(checkDraft(live, { applying_for: '3 Month Program + Community' }, STAMPED, { now: NOW, generic: true, live_form: { read_at: NOW.toISOString(), complete: true } })), ['applying_for:3:option_text:live_form']);
  assert.deepEqual(rules(catalog({ track: '3 Month Program + Community' })), ['track:3:option_text:catalog']);
});

test('v3.9.5 review B3: a phone number needs its shape or a phone word; choice_like and year never pass traction', () => {
  assert.equal(dropCodes('+2500000 downloads').trim(), '+2500000 downloads');
  assert.equal(dropCodes('+1 555 123 4567').trim(), '');
  assert.equal(dropCodes('WhatsApp +15551234567').includes('5551234567'), false);
  assert.equal(choiceLike('1,200 users'), false);
  assert.equal(choiceLike('Top 3 weekly'), false);
  // A catalog or live form text field's answer is never choice-like.
  const textForm = genericProgramOf({ id: 'private-t', title: 'T', url: 'https://t.example.org' }, NOW, [{ key: 'cohort', label: 'Cohort', type: 'text', required: false, from: 'builder', kind: 'other' }]);
  assert.deepEqual(flagged(checkDraft(textForm, { cohort: 'Cohort 12' }, STAMPED, { now: NOW, generic: true, live_form: { read_at: NOW.toISOString(), complete: true } })), ['cohort:12:no_context']);
  assert.deepEqual(flagged(generic({ y: '2019 users' })), ['y:2019:traction_unproven:users']);
});

test('v3.9.5 review B2: field_options never whitelists a claim: not over a form field, not a sentence, never before traction', () => {
  const claim = 'We have 1,200 users and $150K MRR';
  // Private (generic, no form): the agent's "option" is a sentence with traction in it.
  const priv = generic({ traction: claim }, STAMPED, { field_options: { traction: [claim] } });
  assert.deepEqual(flagged(priv), ['traction:1,200:traction_unproven:users', 'traction:$150K:traction_unproven:revenue']);
  assert.equal(priv.pass, false);
  // Catalog: the program has its own field for the key; the agent's options for it are never read.
  const cat = catalog({ housing: claim }, { field_options: { housing: [claim] } });
  assert.deepEqual(flagged(cat), ['housing:1,200:traction_unproven:users', 'housing:$150K:traction_unproven:revenue']);
  // A choice-shaped option that names traction is not an option either ("1,000+ users").
  assert.deepEqual(flagged(generic({ size: '1,000+ users' }, STAMPED, { field_options: { size: ['1,000+ users', 'Under 1,000 users'] } })), ['size:1,000:traction_unproven:users']);
  // A live form field: the agent's options for its key are never read, only the form's own.
  const live = genericProgramOf({ id: 'private-l', title: 'L', url: 'https://l.example.org' }, NOW, [{ key: 'cohort', label: 'Cohort', type: 'text', required: false, from: 'builder', kind: 'other' }]);
  assert.deepEqual(flagged(checkDraft(live, { cohort: 'Cohort 12' }, STAMPED, { now: NOW, generic: true, field_options: { cohort: ['Cohort 12'] }, live_form: { read_at: NOW.toISOString(), complete: true } })), ['cohort:12:no_context']);
});

test('review round 2 (SF1): unlisted traction nouns and "N <counted things>" never pass as option or choice on a generic check', () => {
  const nouns: [string, string][] = [
    ['300 MAUs', 'users'], ['50 DAUs', 'users'], ['80 WAUs', 'users'], ['20 startups', 'users'], ['12 pilots', 'revenue'],
    ['3 contracts', 'revenue'], ['7 deals', 'revenue'], ['40 logos', 'users'], ['NPS 72', 'other'], ['500 API hits', 'other'],
    ['900 API calls', 'other'], ['40 clones', 'stars'], ['12 forks', 'stars'], ['300 mentions', 'other'], ['10k impressions', 'users'],
    ['50 leads', 'users'], ['200 signups', 'users'], ['12 hospitals', 'other'], ['30 schools onboarded', 'other'],
  ];
  for (const [answer, claim] of nouns) {
    const n = answer.match(/\d+k?/)![0];
    assert.deepEqual(flagged(generic({ c: answer })), [`c:${n}:traction_unproven:${claim}`], answer);
    // The agent's field_options never pass it either.
    assert.deepEqual(flagged(generic({ c: answer }, STAMPED, { field_options: { c: [answer, 'None yet'] } })), [`c:${n}:traction_unproven:${claim}`], `${answer} (agent option)`);
    assert.equal(choiceLike(answer), false, answer);
  }
  // A whole answer that is an option the live form itself lists passes; a sentence holding it does not.
  const live = genericProgramOf({ id: 'private-h', title: 'H', url: 'https://h.example.org' }, NOW, [{ key: 'size', label: 'How big is your network?', type: 'choice', required: true, from: 'builder', kind: 'other', options: ['1-12 hospitals', '13+ hospitals'] }]);
  const liveCheck = (size: string) => checkDraft(live, { size }, STAMPED, { now: NOW, generic: true, live_form: { read_at: NOW.toISOString(), complete: true } });
  assert.deepEqual(rules(liveCheck('1-12 hospitals')), ['size:1:option_text:live_form', 'size:12:option_text:live_form']);
  assert.deepEqual(flagged(liveCheck('We work with 12 hospitals')), ['size:12:traction_unproven:other']);
  // Spans, money, equity and the team's own count are not counted things.
  for (const a of ['18-24 months', 'Cohort 12']) assert.equal(choiceLike(a), true, a);
  assert.deepEqual(flagged(generic({ a: 'I have 8 years of experience and 1,000,000 shares.' })), []);
  assert.deepEqual(identity(generic({ t: 'We have 2 co-founders.', u: 'We have 12 employees.', v: 'A team of 4 engineers with 9,000 members.' })), ['t:2:team', 'u:12:team', 'v:4:team']);
  assert.deepEqual(identity(generic({ r: 'Cap table: $150K from angels.' })), ['r:$150K:funding']);
});

test('review round 2 (SF2): a label word like "to date" or "since" never makes a plain count a date fact', () => {
  const labelled = (label: string, answer: string) => {
    const p = genericProgramOf({ id: 'private-lbl', title: 'L', url: 'https://lbl.example.org' }, NOW, [{ key: 'a', label, type: 'text', required: false, from: 'builder', kind: 'other' }]);
    return checkDraft(p, { a: answer }, STAMPED, { now: NOW, generic: true, live_form: { read_at: NOW.toISOString(), complete: true } });
  };
  assert.deepEqual(flagged(labelled('Users to date', '1,200')), ['a:1,200:no_context']);
  assert.deepEqual(flagged(labelled('Active since', '300')), ['a:300:no_context']);
  assert.deepEqual(flagged(labelled('Visa status', '1,200')), ['a:1,200:no_context']);
  // The shape the label names still passes: a year, a month-year, an age.
  assert.deepEqual(identity(labelled('Founding date', '2019')), ['a:2019:dates']);
  assert.deepEqual(identity(labelled('Founded (month and year)', 'March 2024')), ['a:2024:dates']);
  assert.deepEqual(identity(labelled('Your age', '44')), ['a:44:dates']);
  assert.deepEqual(flagged(labelled('Your age', '440')), ['a:440:no_context']);
});
