/**
 * Brain v1 A2: the playbook loader. The real files in lib/brain/playbook/ (v0.6) resolve for every stage and role,
 * every step has a fixed id that is unique across all files, and an untagged step fails. The parser is also run on
 * inline fixtures, and the repo copy is compared with the owner's original in docs/earnkit-v1/playbook/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CADENCES,
  PlaybookFormatError,
  PlaybookInputError,
  ROLES,
  STAGES,
  findPlaybookDir,
  loadPlaybook,
  parsePlaybook,
  playbookVersion,
  readPlaybookFiles,
  standingText,
  stepsFor,
  type PlaybookStep,
} from './playbook';

const COPY = join(import.meta.dirname, 'playbook');
const ORIGINAL = join(import.meta.dirname, '..', '..', '..', '..', 'docs', 'earnkit-v1', 'playbook');
const REAL = readPlaybookFiles(COPY);
const EM_DASH = '—';

const allSteps = (): PlaybookStep[] => STAGES.flatMap((s) => ROLES.flatMap((r) => stepsFor(s, r)));
const ids = (steps: PlaybookStep[]) => steps.map((s) => s.id);

/** A small playbook: a README with the table, and two files that both answer validate · Chief. */
const README = [
  '# Test playbook (v9.4, Jan 1, 2027)',
  '',
  '## Which file answers which role in which stage',
  '',
  '| | discover | intake | validate | build | sell | deliver | killed |',
  '|---|---|---|---|---|---|---|---|',
  '| **Chief** | – | – | two (notes, more notes), one | – | – | – | – |',
  '| **CTO** | – | – | – | one | – | – | – |',
  '| **Growth** | – | – | – | – | – | – | – |',
  '| **Researcher** | – | – | – | – | – | – | – |',
  '| **CFO** | – | – | – | – | – | – | – |',
  '',
  '## Next section',
  '',
  '| not | the table |',
].join('\n');
const ONE = [
  '# One',
  '',
  '### validate · Chief',
  'A line before the steps.',
  '1. First of one. {#one-first}',
  '2. **Bold** step with sub-points: {#one-second daily}',
  '   - a bullet',
  '   1. a nested number',
  '   A closing line.',
  '3. Third of one. {#one-third weekly}',
  'A line after the steps.',
  '',
  '### build · CTO',
  '1. Build it. {#one-build}',
  '',
  '## Legal minimum',
  '1. A numbered line outside a step section.',
  '',
  '### all roles · every run',
  '1. Standing one.',
  '2. Standing two.',
].join('\n');
const TWO = ['# Two', '', '### validate · CHIEF', '1. First of two. {#two-first}'].join('\n');
const FIXTURE = { 'README.md': README, 'one.md': ONE, 'two.md': TWO };

const formatError = (files: Record<string, string>, message: RegExp) =>
  assert.throws(
    () => parsePlaybook(files),
    (e) => e instanceof PlaybookFormatError && message.test(e.message),
  );

test('the playbook version reads 0.6', () => {
  assert.equal(playbookVersion(), '0.6');
  assert.equal(parsePlaybook(FIXTURE).version, '9.4');
  formatError({ ...FIXTURE, 'README.md': README.replace('(v9.4, Jan 1, 2027)', '') }, /no version/);
});

test('every stage and role resolves to steps or an explicit empty list', () => {
  for (const stage of STAGES)
    for (const role of ROLES) {
      const steps = stepsFor(stage, role);
      assert.ok(Array.isArray(steps), `${stage} · ${role}`);
      for (const s of steps) {
        assert.ok(s.id && s.text.trim() && s.file.endsWith('.md'), `${stage} · ${role}: ${s.id}`);
        assert.ok(s.id.length <= 40, `${s.id} is short`);
      }
    }
  // The pairs the README gives steps to, and the ones it marks as none.
  const empty = STAGES.flatMap((s) => ROLES.filter((r) => stepsFor(s, r).length === 0).map((r) => `${s}/${r}`));
  assert.deepEqual(empty, [
    'discover/chief',
    'discover/cto',
    'discover/growth',
    'discover/cfo',
    'intake/cfo',
    'validate/researcher',
    'build/researcher',
    'sell/researcher',
    'deliver/researcher',
    'killed/chief',
    'killed/researcher',
    'killed/cto',
    'killed/growth',
    'killed/cfo',
  ]);
  assert.equal(stepsFor('discover', 'researcher').length, 4);
});

test('a README table with a missing stage or an empty cell is refused, so "none" is always written down', () => {
  formatError({ ...FIXTURE, 'README.md': README.replace('| killed |', '|').replace(/ – \|$/gm, '') }, /no answer for killed/);
  formatError({ ...FIXTURE, 'README.md': README.replace('| **CFO** | – |', '| **CFO** | |') }, /empty cell for discover · cfo/);
  formatError({ ...FIXTURE, 'README.md': README.replace('**CFO**', '**Janitor**') }, /unknown role "janitor"/);
  formatError({ ...FIXTURE, 'README.md': README.replace('two (notes, more notes), one', 'two, one, three') }, /names three\.md/);
});

test('step ids are unique across the whole playbook', () => {
  const all = ids(allSteps());
  assert.ok(all.length > 80, `${all.length} steps`);
  assert.equal(new Set(all).size, all.length);
  for (const id of all) assert.match(id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  // Every tag in the files is a served step: none sits where the loader does not look.
  const tags = Object.entries(REAL)
    .filter(([name]) => name !== 'README.md' && name !== 'TAGS.md')
    .flatMap(([, text]) => [...text.matchAll(/\{#([a-z0-9-]+)/g)].map((m) => m[1]));
  assert.deepEqual([...tags].sort(), [...all].sort());
  // The same id in two files is refused.
  formatError({ ...FIXTURE, 'two.md': TWO.replace('two-first', 'one-third') }, /"one-third" is already used in one\.md/);
});

test('a numbered step with no tag fails', () => {
  formatError({ ...FIXTURE, 'two.md': `${TWO}\n2. A step nobody tagged.` }, /two\.md:5: this step has no tag/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('{#two-first}', '{#two-first monthly}') }, /no tag/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('{#two-first}', '{#Two_First}') }, /no tag/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('First of two. {#two-first}', '{#two-first} First of two.') }, /no tag/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('First of two.', 'First {#x} of two.') }, /more than one tag/);
  // On the real files: taking the tag off any one step is caught.
  const sell = REAL['sell.md'];
  assert.ok(sell.includes(' {#validate-growth-cards daily}'));
  formatError({ ...REAL, 'sell.md': sell.replace(' {#validate-growth-cards daily}', '') }, /sell\.md:\d+: this step has no tag/);
  // And every numbered line under a step heading in the real files carries one.
  for (const [name, text] of Object.entries(REAL)) {
    let inSteps = false;
    for (const line of text.split('\n')) {
      if (line.startsWith('#')) inSteps = /^### .+ · /.test(line) && !/all roles/.test(line);
      else if (inSteps && /^\d+\. /.test(line)) assert.match(line, /\{#[a-z0-9-]+( daily| weekly)?\}$/, `${name}: ${line.slice(0, 50)}`);
    }
  }
});

test('a step heading the README table does not list is refused, not dropped', () => {
  formatError({ ...FIXTURE, 'two.md': `${TWO}\n\n### sell · Growth\n1. Lost step. {#two-lost}` }, /two\.md: has steps for sell · growth/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('validate · CHIEF', 'launch · Chief') }, /unknown stage "launch"/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('validate · CHIEF', 'validate · Intern') }, /unknown role "Intern"/);
});

test('inserting a step does not change any other step id', () => {
  const before = parsePlaybook(FIXTURE).steps.validate.chief;
  const inserted = ONE.replace('2. **Bold**', '2. A new step in the middle. {#one-new daily}\n2. **Bold**');
  const after = parsePlaybook({ ...FIXTURE, 'one.md': inserted }).steps.validate.chief;
  assert.deepEqual(ids(after), ['two-first', 'one-first', 'one-new', 'one-second', 'one-third']);
  assert.deepEqual(
    after.filter((s) => s.id !== 'one-new'),
    before,
  );
  // The same on the real files: a new first step for validate · Growth leaves every other step as it was.
  const real = parsePlaybook(REAL);
  const edited = parsePlaybook({
    ...REAL,
    'sell.md': REAL['sell.md'].replace('### validate · Growth\n', '### validate · Growth\n1. Something new. {#validate-growth-new}\n'),
  });
  const flat = (p: typeof real) => STAGES.flatMap((s) => ROLES.flatMap((r) => p.steps[s][r]));
  assert.deepEqual(
    flat(edited).filter((s) => s.id !== 'validate-growth-new'),
    flat(real),
  );
  assert.equal(flat(edited).length, flat(real).length + 1);
});

test('cadence parses: an id alone is once, and daily and weekly are read from the tag', () => {
  const chief = parsePlaybook(FIXTURE).steps.validate.chief;
  assert.deepEqual(
    chief.map((s) => [s.id, s.cadence]),
    [
      ['two-first', 'once'],
      ['one-first', 'once'],
      ['one-second', 'daily'],
      ['one-third', 'weekly'],
    ],
  );
  const byId = new Map(allSteps().map((s) => [s.id, s]));
  assert.equal(byId.get('validate-growth-cards')?.cadence, 'daily');
  assert.equal(byId.get('sell-cto-qa')?.cadence, 'weekly');
  assert.equal(byId.get('intake-chief-card')?.cadence, 'once');
  assert.equal(byId.get('build-cfo-books')?.cadence, 'weekly');
  assert.equal(byId.get('build-cfo-credits')?.cadence, 'once');
  for (const s of allSteps()) assert.ok(CADENCES.includes(s.cadence), s.id);
  assert.deepEqual(new Set(allSteps().map((s) => s.cadence)), new Set(CADENCES));
});

test('no step text contains the raw tag or its number', () => {
  for (const s of [...allSteps(), ...parsePlaybook(FIXTURE).steps.validate.chief]) {
    assert.ok(!s.text.includes('{#'), s.id);
    assert.ok(!/\{#|\}\s*$/.test(s.text.split('\n')[0]), s.id);
    assert.ok(!/^\d+\.\s/.test(s.text), s.id);
    assert.equal(s.text, s.text.trim(), s.id);
  }
  for (const line of standingText()) assert.ok(!line.includes('{#') && !/^\d+\./.test(line));
});

test('sub-points belong to their step; lines around the steps and numbered lines elsewhere are not steps', () => {
  const p = parsePlaybook(FIXTURE);
  const second = p.steps.validate.chief.find((s) => s.id === 'one-second');
  assert.equal(second?.text, '**Bold** step with sub-points:\n   - a bullet\n   1. a nested number\n   A closing line.');
  assert.equal(p.steps.validate.chief.find((s) => s.id === 'one-third')?.text, 'Third of one.');
  assert.deepEqual(ids(p.steps.build.cto), ['one-build']);
  // The real intake · Chief "Vague" step keeps its three questions.
  const vague = stepsFor('intake', 'chief').find((s) => s.id === 'intake-chief-vague');
  assert.match(vague?.text ?? '', /Who do you know who has a problem you understand\?[\s\S]*End with 3 candidates\./);
  formatError({ ...FIXTURE, 'one.md': ONE.replace('   - a bullet', '   - a bullet {#one-bullet}') }, /sub-point carries no tag/);
});

test('the standing text for every run is returned apart from the steps', () => {
  assert.deepEqual(parsePlaybook(FIXTURE).standing, ['Standing one.', 'Standing two.']);
  const standing = standingText();
  assert.equal(standing.length, 3);
  assert.match(standing[0], /`checkin` first, one step, `report` last\./);
  const texts = new Set(allSteps().map((s) => s.text));
  for (const line of standing) assert.ok(!texts.has(line));
});

test('steps merge across files in the README table order', () => {
  // The fixture table says "two, one" for validate · Chief, against the alphabet.
  assert.deepEqual(
    parsePlaybook(FIXTURE).steps.validate.chief.map((s) => s.file),
    ['two.md', 'one.md', 'one.md', 'one.md'],
  );
  // The real table: validate · Chief draws from validate, offer, money, sell, in that order (defaults has none).
  const files = stepsFor('validate', 'chief').map((s) => s.file);
  assert.deepEqual([...new Set(files)], ['validate.md', 'offer.md', 'money.md', 'sell.md']);
  assert.deepEqual(files, [...files].sort((a, b) => ['validate.md', 'offer.md', 'money.md', 'sell.md'].indexOf(a) - ['validate.md', 'offer.md', 'money.md', 'sell.md'].indexOf(b)));
  assert.deepEqual(ids(stepsFor('validate', 'chief')).slice(0, 7), [
    'validate-chief-handoff',
    'validate-chief-base-clock',
    'validate-chief-brief',
    'validate-chief-audit',
    'validate-chief-exit',
    'validate-chief-causality',
    'validate-chief-offer',
  ]);
  // intake · Chief: the setup steps in defaults.md come before intake.md's.
  assert.deepEqual([...new Set(stepsFor('intake', 'chief').map((s) => s.file))], ['defaults.md', 'intake.md']);
  // Two sections with one heading in one file (refund, then dispute) keep the file's order.
  const deliver = ids(stepsFor('deliver', 'chief'));
  assert.ok(deliver.indexOf('deliver-chief-refund-late') < deliver.indexOf('deliver-chief-dispute-tell'));
});

test('the CFO has its own stage headings and "all roles" is not a role', () => {
  assert.deepEqual(ids(stepsFor('validate', 'cfo')), ['validate-cfo-payments']);
  assert.deepEqual(ids(stepsFor('build', 'cfo')), ['build-cfo-payments', 'build-cfo-books', 'build-cfo-credits']);
  assert.deepEqual(ids(stepsFor('sell', 'cfo')), ['sell-cfo-payments', 'sell-cfo-books']);
  assert.deepEqual(ids(stepsFor('deliver', 'cfo')), ['deliver-cfo-payments', 'deliver-cfo-books']);
  // sell.md's two steps once numbered "5." are two steps with their own ids.
  const growth = ids(stepsFor('validate', 'growth'));
  assert.ok(growth.includes('validate-growth-log') && growth.includes('validate-growth-report'));
  assert.match(REAL['sell.md'], /^6\. Report counts and 5 sample threads/m);
});

test('an unknown stage or role is a typed input error', () => {
  const refused = (run: () => unknown, field: string) =>
    assert.throws(run, (e) => {
      assert.ok(e instanceof PlaybookInputError);
      assert.equal(e.field, field);
      assert.match(e.message, /^Unknown (stage|role)\. Use one of: /);
      assert.ok(!/playbook\.ts|undefined|\/Users\//.test(e.message));
      return true;
    });
  refused(() => stepsFor('launch', 'chief'), 'stage');
  refused(() => stepsFor('validate', 'ceo'), 'role');
  refused(() => stepsFor('', ''), 'stage');
  refused(() => stepsFor('__proto__', 'chief'), 'stage');
  refused(() => stepsFor('validate', 'constructor'), 'role');
  refused(() => stepsFor(undefined as unknown as string, 'chief'), 'stage');
  // Any letter case matches, as the headings write "Chief" and the callers "chief".
  assert.deepEqual(stepsFor('Validate', ' CHIEF '), stepsFor('validate', 'chief'));
});

test('the files are found from the repo root and from apps/frontend, and parsed once', () => {
  assert.equal(findPlaybookDir(join(import.meta.dirname, '..', '..', '..', '..')), COPY);
  assert.equal(findPlaybookDir(join(import.meta.dirname, '..', '..')), COPY);
  assert.equal(findPlaybookDir('/nonexistent'), null);
  assert.equal(loadPlaybook(), loadPlaybook());
  assert.deepEqual(loadPlaybook(), parsePlaybook(REAL));
});

test('the repo copy holds every original file, and the original is unchanged v0.5', () => {
  assert.ok(existsSync(ORIGINAL));
  const originals = readdirSync(ORIGINAL).filter((f) => f.endsWith('.md'));
  assert.equal(originals.length, 10);
  for (const f of originals) assert.ok(REAL[f], f);
  assert.deepEqual(Object.keys(REAL).filter((f) => !originals.includes(f)), ['TAGS.md']);
  assert.match(readFileSync(join(ORIGINAL, 'README.md'), 'utf8'), /^# EarnKit playbook \(v0\.5,/);
  assert.ok(!readFileSync(join(ORIGINAL, 'sell.md'), 'utf8').includes('{#'));
});

test('the three stale lines are fixed and the privacy rule is in the safety rules', () => {
  const d = REAL['defaults.md'];
  assert.ok(!/Railway cron/.test(d) && /No cron\. The Chief's `checkin` finds missed runs/.test(d));
  assert.ok(!/other two bots/.test(d) && /five roles \(Chief, Researcher, CTO, Growth, CFO\)/.test(d));
  assert.match(d, /^5\. \*\*Privacy\.\*\* The brain stores no client or buyer content beyond a short excerpt/m);
  assert.match(d, /sensitive personal data needs a privacy review logged before `build`/);
  assert.match(REAL['sell.md'], /The founder sends by hand on whichever channel they already use with that person/);
  assert.match(REAL['README.md'], /^- v0\.6: /m);
});

test('no em dash appears in any line added to the copy', () => {
  let added = 0;
  for (const [name, text] of Object.entries(REAL)) {
    const original = existsSync(join(ORIGINAL, name)) ? new Set(readFileSync(join(ORIGINAL, name), 'utf8').split('\n')) : new Set<string>();
    for (const line of text.split('\n')) {
      if (original.has(line)) continue;
      added++;
      assert.ok(!line.includes(EM_DASH), `${name}: ${line.slice(0, 60)}`);
      // A changed line differs from an original one only by its tag, or it is new text: either way, no em dash.
    }
  }
  assert.ok(added > 100, `${added} lines added or changed`);
  for (const s of allSteps()) assert.ok(!s.text.includes(EM_DASH), s.id);
});
