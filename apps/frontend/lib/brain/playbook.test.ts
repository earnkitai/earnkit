/**
 * Brain v1 A2: the playbook loader. The real files in lib/brain/playbook/ (v0.6) resolve for every stage and role,
 * every step has a fixed id that is unique across all files, and an untagged step fails. The parser is also run on
 * inline fixtures, and the repo copy is compared with the owner's original in docs/earnkit-v1/playbook/: a step is
 * the owner's line word for word unless it is on the list of steps v0.6 added or reworded.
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
  RUN_CADENCES,
  STAGES,
  findPlaybookDir,
  loadPlaybook,
  appliesTo,
  parsePlaybook,
  playbookVersion,
  readPlaybookFiles,
  referenceFor,
  referencesForStep,
  runCadence,
  standingText,
  stepsFor,
  type PlaybookStep,
  type Role,
  type RunCadence,
  type Stage,
} from './playbook';

const COPY = join(import.meta.dirname, 'playbook');
const ORIGINAL = join(import.meta.dirname, '..', '..', '..', '..', 'docs', 'earnkit-v1', 'playbook');
const REAL = readPlaybookFiles(COPY);
const EM_DASH = '—';

const allSteps = (): PlaybookStep[] => STAGES.flatMap((s) => ROLES.flatMap((r) => stepsFor(s, r)));
const ids = (steps: readonly PlaybookStep[]) => steps.map((s) => s.id);
const fake = (file: string, text: string): PlaybookStep => ({ id: 'x', cadence: 'once', file, text });
const stepById = (id: string): PlaybookStep => {
  const s = allSteps().find((x) => x.id === id);
  assert.ok(s, `step ${id}`);
  return s;
};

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
  '',
  '## Cadence (`next_due`)',
  '',
  '| Role | discover | intake | validate | build | sell | deliver | killed |',
  '|---|---|---|---|---|---|---|---|',
  '| Chief | – | – | daily brief | – | – | – | – |',
  '| CTO | – | – | – | on handoff | – | – | – |',
  '| Growth | – | – | – | – | – | – | – |',
  '| Researcher | – | – | – | – | – | – | – |',
  '| CFO | – | – | on payment | weekly books; credit scan once | – | – | – |',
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

test('the playbook version reads 0.7', () => {
  assert.equal(playbookVersion(), '0.7');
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
  formatError({ ...FIXTURE, 'two.md': TWO.replace('{#two-first}', '{#two-first monthly}') }, /two\.md:4: the tag is not valid/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('{#two-first}', '{#Two_First}') }, /the tag is not valid/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('{#two-first}', '{#two-first') }, /the tag is not valid/);
  // A tag in the middle or at the start of the line is named as that, not as a missing tag.
  formatError({ ...FIXTURE, 'two.md': TWO.replace('First of two. {#two-first}', '{#two-first} First of two.') }, /two\.md:4: the tag is not at the end/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('First of two. {#two-first}', 'First {#two-first} of two.') }, /the tag is not at the end/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('First of two.', 'First {#x} of two.') }, /more than one tag/);
  // On the real files: taking the tag off any one step is caught.
  const sell = REAL['sell.md'];
  assert.ok(sell.includes(' {#validate-growth-cards daily}'));
  formatError({ ...REAL, 'sell.md': sell.replace(' {#validate-growth-cards daily}', '') }, /sell\.md:\d+: this step has no tag/);
  // And every numbered line under a step heading in the real files carries one.
  for (const [name, text] of Object.entries(REAL)) {
    let inSteps = false;
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('#')) inSteps = /^### .+ · /.test(line) && !/all roles/.test(line);
      else if (inSteps && /^\d+\. /.test(line)) assert.match(line, /\{#[a-z0-9-]+( daily| weekly)?( (only|who)=[a-z_,]+)*\}$/, `${name}: ${line.slice(0, 50)}`);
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
  assert.match(vague?.text ?? '', /Who do you know who has a problem you understand\?[\s\S]*End with 3 candidates, each one buyer/);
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
  // The Chief's build and sell cells end with measure, so the brief and the exit step come last.
  assert.deepEqual([...new Set(stepsFor('build', 'chief').map((s) => s.file))], ['offer.md', 'sell.md', 'money.md', 'measure.md']);
  assert.deepEqual([...new Set(stepsFor('sell', 'chief').map((s) => s.file))], ['sell.md', 'money.md', 'measure.md']);
  assert.deepEqual(ids(stepsFor('build', 'chief')).slice(-2), ['build-chief-brief', 'build-chief-exit']);
});

test('the CFO has its own stage headings and "all roles" is not a role', () => {
  assert.deepEqual(ids(stepsFor('validate', 'cfo')), ['validate-cfo-payments']);
  assert.deepEqual(ids(stepsFor('build', 'cfo')), ['build-cfo-payments', 'build-cfo-books', 'build-cfo-credits']);
  assert.deepEqual(ids(stepsFor('sell', 'cfo')), ['sell-cfo-payments', 'sell-cfo-books']);
  assert.deepEqual(ids(stepsFor('deliver', 'cfo')), ['deliver-cfo-payments', 'deliver-cfo-books']);
  // sell.md's two steps once numbered "5." are two steps with their own ids.
  const growth = ids(stepsFor('validate', 'growth'));
  assert.ok(growth.includes('validate-growth-log') && growth.includes('validate-growth-report'));
  assert.match(REAL['sell.md'], /^5\. Report counts and 5 sample threads/m);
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
  assert.match(REAL['sell.md'], /^The founder sends by hand on any channel: X DM, X reply, email, WhatsApp, LinkedIn or other\. The bot drafts; the founder sends\./m);
  assert.match(stepById('intake-chief-setup-tell').text, /drafted by the bots and sent by the founder by hand, on any channel\.$/);
  // Nothing reads as forbidding a first message to a person the founder has never spoken to.
  for (const [name, text] of Object.entries(REAL)) if (name !== 'TAGS.md') assert.ok(!/already uses? with/.test(text), name);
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

// ---- Fix round: the copy says only what the v1 brain does ----

test('a payment is verified only from a reported Stripe id; no scan, re-check, webhook or cron is promised', () => {
  const money = REAL['money.md'];
  assert.match(money, /^- `verified`: .*only when a bot reports its Stripe charge or payment intent id through `report` \(event `payment_reported`\) and the brain looks it up in Stripe, read-only\./m);
  assert.match(money, /^- Refunds and disputes: the brain does not re-check them in v1\. The founder sees a refund or dispute in Stripe and tells the Chief, who logs it\.$/m);
  const clause = "Report each new payment's Stripe charge or payment intent id so the brain can verify it.";
  for (const id of ['build-chief-payment-check', 'validate-cfo-payments', 'build-cfo-payments', 'sell-cfo-payments', 'deliver-cfo-payments'])
    assert.ok(stepById(id).text.endsWith(clause), id);
  for (const [name, text] of Object.entries(REAL)) {
    if (name === 'TAGS.md') continue;
    assert.ok(!/payment link on each|re-fetch|checkin re-checks|checkin shows a disputed/i.test(text), name);
    // Each "re-check", "webhook" or "cron" that is left says the brain does not do it, or is a source row.
    for (const line of text.split(/\r?\n/)) {
      if (/re-check/.test(line)) assert.match(line, /does not re-check/, `${name}: ${line.slice(0, 60)}`);
      if (/\bcron\b/i.test(line)) assert.match(line, /[Nn]o cron/, `${name}: ${line.slice(0, 60)}`);
      if (/webhook/i.test(line)) assert.match(line, /no webhook|simpler than Connect or a webhook|^\| M9 /, `${name}: ${line.slice(0, 60)}`);
    }
  }
});

test('the refund and dispute procedures are one step each, in every stage from validate', () => {
  for (const stage of ['validate', 'build', 'sell', 'deliver']) {
    const refund = stepById(`${stage}-chief-refund`);
    const dispute = stepById(`${stage}-chief-dispute`);
    assert.ok(ids(stepsFor(stage, 'chief')).includes(refund.id) && ids(stepsFor(stage, 'chief')).includes(dispute.id), stage);
    assert.equal(refund.cadence, 'daily');
    assert.equal(dispute.cadence, 'daily');
    const points = (s: PlaybookStep) => s.text.split('\n').slice(1);
    assert.deepEqual(points(refund).map((l) => l.slice(0, 5)), ['   1.', '   2.', '   3.', '   4.', '   5.', '   6.']);
    assert.equal(points(dispute).length, 4);
    assert.match(refund.text, /Inbound text alone triggers nothing\.[\s\S]*tells the Chief, who logs it as refunded[\s\S]*except a delivery failure/);
    assert.match(dispute.text, /The founder sees a disputed charge in Stripe and tells the Chief[\s\S]*No delivery proof: accept the dispute or refund\.$/);
    // The same words in every stage.
    assert.equal(refund.text, stepById('deliver-chief-refund').text);
    assert.equal(dispute.text, stepById('deliver-chief-dispute').text);
  }
  assert.ok(!allSteps().some((s) => /^deliver-chief-(refund|dispute)-/.test(s.id)));
});

test('the Chief buyer duties in build and sell are the three validate steps word for word', () => {
  for (const duty of ['buyer-replies', 'welcome', 'refund-request'])
    for (const stage of ['build', 'sell']) {
      assert.equal(stepById(`${stage}-chief-${duty}`).text, stepById(`validate-chief-${duty}`).text);
      assert.equal(stepById(`${stage}-chief-${duty}`).cadence, 'daily');
    }
  assert.ok(!allSteps().some((s) => /keep the `validate` buyer duties going/.test(s.text)));
});

test('every stage after validate has a Chief exit step that waits for the founder\'s yes', () => {
  const ending = /[Aa]sk the founder for a yes\. Move the stage only after the yes; no answer means remind in the daily brief and wait\.$/;
  const exits: Record<string, RegExp> = {
    'build-chief-exit': /delivered to the first buyers/,
    'sell-chief-exit': /10 verified customers, or the Chief review at day 70 from the first send/,
    'deliver-chief-exit': /the one decision within 1 day: continue \(`sell`\), repeat \(new offer\), or stop/,
    'killed-chief-next-offer': /show it once, by the pick rule \(intake\.md\), and ask for a yes; the stage moves only after the yes/,
  };
  for (const [id, words] of Object.entries(exits)) {
    const s = stepById(id);
    assert.equal(s.file, 'measure.md');
    // v1.1 E: the closing step in killed is done once, so a stopped project runs no daily routine.
    assert.equal(s.cadence, id === 'killed-chief-next-offer' ? 'once' : 'daily');
    assert.match(s.text, words);
    if (id === 'killed-chief-next-offer') continue;
    assert.match(s.text, ending, id);
  }
  assert.deepEqual(ids(stepsFor('killed', 'chief')), ['killed-chief-next-offer']);
  assert.deepEqual(ids(stepsFor('deliver', 'chief')).slice(0, 2), ['deliver-chief-brief', 'deliver-chief-exit']);
});

test('validate serves the CTO the test payment before its report, and Growth the ready check as its first daily step', () => {
  assert.deepEqual(ids(stepsFor('validate', 'cto')), ['validate-cto-payment-link', 'validate-cto-test-payment', 'validate-cto-terms-page', 'validate-cto-report']);
  const page = stepById('validate-cto-terms-page').text;
  assert.match(page, /report the offer and seller fields for the terms page \(event `offer_set`\)/);
  assert.match(page, /renders from those fields once they are reported/);
  assert.ok(!/publish the minimal terms page/.test(page));
  assert.deepEqual(ids(stepsFor('intake', 'cto')), ['intake-cto-delivery-paragraph']);
  // Growth: the once steps in order, then the daily steps with "ready" first.
  const growth = stepsFor('validate', 'growth');
  assert.deepEqual(ids(growth.filter((s) => s.cadence === 'once')), ['validate-growth-list', 'validate-growth-template', 'validate-growth-list-approval']);
  assert.deepEqual(ids(growth.filter((s) => s.cadence === 'daily')), [
    'validate-growth-ready',
    'validate-growth-checkins',
    'validate-growth-cards',
    'validate-growth-log',
    'validate-growth-report',
  ]);
  assert.ok(!REAL['validate.md'].includes('Draft the daily sitting (sell.md)') && !/^\d+\. Read replies \(sell\.md\)/m.test(REAL['validate.md']));
  // The Chief's daily steps in validate, in served order.
  assert.deepEqual(ids(stepsFor('validate', 'chief').filter((s) => s.cadence === 'daily')), [
    'validate-chief-base-clock',
    'validate-chief-brief',
    'validate-chief-audit',
    'validate-chief-exit',
    'validate-chief-causality',
    'validate-chief-refund',
    'validate-chief-dispute',
    'validate-chief-buyer-replies',
    'validate-chief-welcome',
    'validate-chief-refund-request',
  ]);
});

test('the two standing rules are in the build.md Rules list, not steps', () => {
  const all = ids(allSteps());
  assert.ok(!all.includes('validate-cto-no-build') && !all.includes('build-cto-tech-debt'));
  const rules = referenceFor('build.md').find((s) => s.heading === 'Rules');
  assert.match(rules?.text ?? '', /^- In `validate`: Do not build the product\. A mockup or screenshot is allowed\. The page may not claim features that do not exist\.$/m);
  assert.match(rules?.text ?? '', /^- In `build`: Accept tech debt\. Do not refactor before 10 customers\.$/m);
});

test('the README nits: the CFO line, the next deploy, the short excerpt, one line per role', () => {
  const readme = REAL['README.md'];
  assert.match(readme, /CFO: payment reporting from `validate` on, the weekly books line from `build` on \(money\.md\)\./);
  assert.ok(!/CFO in every stage/.test(readme));
  assert.match(readme, /Editing a file changes the next deploy\./);
  assert.match(readme, /^- v0\.6: .*the brain stores no client content beyond a short excerpt/m);
  assert.match(REAL['measure.md'], /^3\. One line per role\.$/m);
  assert.match(REAL['TAGS.md'], /validate-cto-no-build[\s\S]*Draft the daily sitting \(sell\.md\)/);
});

// ---- L4: owner lines stay word for word ----

/** Steps v0.6 added, merged or reworded on purpose. Every other step is the owner's original line plus its tag. */
const NOT_THE_OWNERS_WORDS = [
  // A2: the stale lines (sends on any channel; five roles, one or more bots).
  'intake-chief-setup-tell',
  'intake-chief-roles',
  // A2: the daily brief step in the stages that had none.
  'build-chief-brief',
  'sell-chief-brief',
  'deliver-chief-brief',
  // Fix round: the terms page renders from reported fields.
  'validate-cto-terms-page',
  // B1 fix: the payment link must carry metadata earnkit_project=<slug>.
  'validate-cto-payment-link',
  // Fix round: report each payment's Stripe id.
  'build-chief-payment-check',
  'validate-cfo-payments',
  'build-cfo-payments',
  'sell-cfo-payments',
  'deliver-cfo-payments',
  // Fix round: one refund step and one dispute step, in every stage from validate.
  'validate-chief-refund',
  'build-chief-refund',
  'sell-chief-refund',
  'deliver-chief-refund',
  'validate-chief-dispute',
  'build-chief-dispute',
  'sell-chief-dispute',
  'deliver-chief-dispute',
  // Fix round: the stage exits.
  'build-chief-exit',
  'sell-chief-exit',
  'deliver-chief-exit',
  'killed-chief-next-offer',
  // v1.1 (playbook v0.7): the class is reported; each check names its role; the facts to find are named.
  'intake-chief-classify',
  'intake-chief-vague',
  'intake-chief-checks',
  'intake-chief-setup-find',
  'intake-researcher-demand',
  'intake-growth-count',
  // v1.1 F: the move to intake carries the picked idea.
  'discover-researcher-show',
];

test('every step is the owner\'s original line plus its tag, except the steps v0.6 changed on purpose', () => {
  const originalSteps = new Set<string>();
  const originalLines = new Set<string>();
  for (const f of readdirSync(ORIGINAL).filter((n) => n.endsWith('.md')))
    for (const line of readFileSync(join(ORIGINAL, f), 'utf8').split(/\r?\n/)) {
      originalLines.add(line.trimEnd());
      const m = /^\d+\.\s+(.*)$/.exec(line);
      if (m) originalSteps.add(m[1].trim());
    }
  const isOwners = (s: PlaybookStep) => {
    const [first, ...rest] = s.text.split('\n');
    return originalSteps.has(first) && rest.every((l) => originalLines.has(l));
  };
  const all = allSteps();
  for (const id of NOT_THE_OWNERS_WORDS) assert.ok(all.some((s) => s.id === id), `${id} is on the list and not in the playbook`);
  assert.equal(new Set(NOT_THE_OWNERS_WORDS).size, NOT_THE_OWNERS_WORDS.length);
  const changed = all.filter((s) => !isOwners(s)).map((s) => s.id);
  assert.deepEqual([...changed].sort(), [...NOT_THE_OWNERS_WORDS].sort());
  assert.ok(all.length - changed.length > 60, `${all.length - changed.length} owner steps pinned`);
  // The check bites: one changed word in an owner step is caught.
  const edited = parsePlaybook({ ...REAL, 'sell.md': REAL['sell.md'].replace('Only go and warm-intro people get cards.', 'Only go people get cards.') });
  assert.ok(!isOwners(edited.steps.validate.growth.find((s) => s.id === 'validate-growth-cards') as PlaybookStep));
  assert.ok(isOwners(stepById('validate-growth-cards')));
});

// ---- L1: a strict parser ----

test('files with Windows line ends parse the same', () => {
  const crlf = Object.fromEntries(Object.entries(FIXTURE).map(([k, v]) => [k, v.replace(/\n/g, '\r\n')]));
  assert.deepEqual(parsePlaybook(crlf), parsePlaybook(FIXTURE));
  const real = Object.fromEntries(Object.entries(REAL).map(([k, v]) => [k, v.replace(/\r?\n/g, '\r\n')]));
  assert.deepEqual(parsePlaybook(real), parsePlaybook(REAL));
  assert.ok(!parsePlaybook(crlf).steps.validate.chief.some((s) => s.text.includes('\r')));
});

test('a tag outside a step is refused, never dropped', () => {
  // No section open: a numbered, tagged line under a "##" heading or before any heading.
  formatError({ ...FIXTURE, 'two.md': `${TWO}\n\n## Notes\n1. Lost step. {#two-lost}` }, /two\.md:7: a tag sits outside a step/);
  formatError({ ...FIXTURE, 'two.md': `1. Lost step. {#two-lost}\n${TWO}` }, /two\.md:1: a tag sits outside a step/);
  // In a section, on a line that is not a numbered step.
  formatError({ ...FIXTURE, 'two.md': `${TWO}\n- A bullet, not a step. {#two-bullet}` }, /two\.md:5: a tag sits outside a step/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('1. First of two.', '1) First of two.') }, /two\.md:4: a tag sits outside a step/);
  formatError({ ...FIXTURE, 'two.md': TWO.replace('### validate · CHIEF', '### validate · CHIEF\nA line.\n   An indented line with no step above. {#two-x}') }, /two\.md:5: a tag sits outside a step/);
  // On a heading, and in the standing text.
  formatError({ ...FIXTURE, 'two.md': TWO.replace('### validate · CHIEF', '### validate · CHIEF {#two-h}') }, /two\.md:3: a tag sits outside a step/);
  formatError({ ...FIXTURE, 'one.md': ONE.replace('1. Standing one.', 'Standing {#one-s} one.') }, /standing text carries no tag/);
  // A heading that is not a heading ("###validate") leaves its steps with no section: refused too.
  formatError({ ...FIXTURE, 'two.md': TWO.replace('### validate', '###validate') }, /two\.md:4: a tag sits outside a step/);
});

test('a step heading with a hyphen or no spaces is read at level 3, and refused at any other level', () => {
  const two = (heading: string) => parsePlaybook({ ...FIXTURE, 'two.md': TWO.replace('### validate · CHIEF', heading) });
  const want = parsePlaybook(FIXTURE).steps.validate.chief;
  for (const heading of ['### validate - Chief', '### validate·Chief', '### validate-Chief', '### `validate` · Chief', '###  validate  ·  chief  '])
    assert.deepEqual(two(heading).steps.validate.chief, want, heading);
  for (const heading of ['#### validate · Chief', '## validate · Chief', '# validate - Chief', '#### validate·Chief', '## validate-Chief'])
    assert.throws(
      () => two(heading),
      (e) => e instanceof PlaybookFormatError && /two\.md:3: a step heading takes three # marks/.test(e.message),
      heading,
    );
  assert.throws(() => two('### validate · Chief · extra'), (e) => e instanceof PlaybookFormatError && /a step heading reads/.test(e.message));
  assert.throws(() => two('### validate ·'), (e) => e instanceof PlaybookFormatError && /a step heading reads/.test(e.message));
  assert.throws(() => two('### launch - Chief'), (e) => e instanceof PlaybookFormatError && /unknown stage "launch"/.test(e.message));
  assert.throws(() => two('## all roles · every run'), (e) => e instanceof PlaybookFormatError && /standing text heading takes three/.test(e.message));
  // A hyphen in an ordinary heading is not a step heading.
  const ordinary = parsePlaybook({ ...FIXTURE, 'two.md': `${TWO}\n\n## Follow-ups\nText.\n\n### Verdicts (two 14-day extensions)\nMore.` });
  assert.deepEqual(ordinary.steps.validate.chief, want);
  assert.deepEqual(ordinary.references['two.md'].map((s) => s.heading), ['Follow-ups', 'Verdicts (two 14-day extensions)']);
});

// ---- L2: nobody can change the cached playbook ----

test('what the loader returns is frozen, so a caller cannot corrupt the cache', () => {
  const steps = stepsFor('validate', 'chief');
  const before = JSON.stringify(loadPlaybook());
  // A write to frozen data throws in strict code and is dropped in loose code; either way nothing changes.
  const tryTo = (change: () => void) => {
    try {
      change();
    } catch (e) {
      assert.ok(e instanceof TypeError);
    }
    assert.equal(JSON.stringify(loadPlaybook()), before);
  };
  tryTo(() => (steps as PlaybookStep[]).push({ id: 'x', cadence: 'once', text: 'x', file: 'x.md' }));
  tryTo(() => (steps as PlaybookStep[]).sort(() => -1));
  tryTo(() => ((steps[0] as PlaybookStep).text = 'changed'));
  tryTo(() => (standingText() as string[]).pop());
  tryTo(() => (referenceFor('sell.md') as unknown[]).pop());
  tryTo(() => ((referenceFor('sell.md')[0] as { text: string }).text = 'changed'));
  tryTo(() => ((loadPlaybook().cadence.validate as Record<Role, RunCadence>).chief = 'none'));
  tryTo(() => ((loadPlaybook().steps as Record<string, unknown>).validate = {}));
  tryTo(() => ((loadPlaybook() as { version: string }).version = '9'));
  assert.equal(stepsFor('validate', 'chief')[0].text, steps[0].text);
  assert.ok(Object.isFrozen(steps) && Object.isFrozen(steps[0]) && Object.isFrozen(standingText()) && Object.isFrozen(referenceFor('sell.md')[0]));
  // referencesForStep builds a new list each time; changing it changes nothing else.
  const refs = referencesForStep(steps[0]) as unknown[];
  refs.length = 0;
  assert.ok(referencesForStep(steps[0]).length > 0);
  assert.ok(Object.isFrozen(parsePlaybook(FIXTURE).steps.validate.chief[0]));
});

// ---- L3: reference text ----

test('each file\'s text outside its step sections is kept as reference sections', () => {
  const p = parsePlaybook(FIXTURE);
  assert.deepEqual(p.references['one.md'], [{ file: 'one.md', heading: 'Legal minimum', text: '1. A numbered line outside a step section.' }]);
  assert.deepEqual(p.references['two.md'], []);
  assert.deepEqual(p.references['README.md'].map((s) => s.heading), ['Which file answers which role in which stage', 'Next section', 'Cadence (`next_due`)']);
  const headings = (file: string) => referenceFor(file).map((s) => s.heading);
  assert.deepEqual(headings('sell.md'), [
    'Sell: X, founder-sent, one sitting a day',
    'What YC says that this file is built on',
    'Channel (v0.6)',
    'How X works here (internal Grok Bot guide [M4])',
    'Send math: the daily sitting',
    'Message pattern (the first-DM template the founder approves once)',
    'Pre-sale',
    'Follow-ups',
    'Reading replies',
    'Exit condition',
  ]);
  for (const [file, heading, words] of [
    ['sell.md', 'Send math: the daily sitting', /\*\*N = 15 first DMs a day\*\*/],
    ['sell.md', 'Message pattern (the first-DM template the founder approves once)', /Maximum 60 words in a first DM\./],
    ['offer.md', 'Legal minimum (on the terms page)', /^1\. Seller legal name and contact\.[\s\S]*The seller is the merchant/],
    ['offer.md', 'Price sheet (one table per product, saved with the project)', /Cost floor/],
    ['measure.md', 'Daily brief (Chief, 120 words max)', /^1\. Verified money: today and total[\s\S]*same order daily\.$/],
    ['validate.md', 'One audit: day 14 pace check, day 30 verdict', /\*\*Volume\.\*\*/],
    ['validate.md', 'Verdicts (extension budget: two 14-day extensions, so day 58 at most)', /Weak audit, or under 400 delivered/],
    ['build.md', 'Rules', /Sell first, then build\./],
    ['money.md', 'Verify', /`verified_test`: a test-mode payment\./],
    ['README.md', 'Honest limit', /It cannot create demand\./],
  ] as const) {
    const section = referenceFor(file).find((s) => s.heading === heading);
    assert.ok(section, `${file}: ${heading}`);
    assert.equal(section.file, file);
    assert.match(section.text, words);
  }
  // No step, no tag and no standing line is in any reference section; empty sections ("## Steps") are left out.
  const stepLines = new Set(allSteps().map((s) => s.text.split('\n')[0]));
  for (const file of Object.keys(REAL).filter((f) => f !== 'TAGS.md'))
    for (const s of referenceFor(file)) {
      assert.ok(s.text.trim() && s.text === s.text.trim(), `${file}: ${s.heading}`);
      assert.ok(!s.text.includes('{#') || file === 'README.md', `${file}: ${s.heading}`);
      assert.ok(!/ · /.test(s.heading), s.heading);
      assert.notEqual(s.heading, 'Steps');
      for (const line of s.text.split('\n')) assert.ok(!stepLines.has(line.replace(/^\d+\.\s+/, '')), `${file}: ${line.slice(0, 50)}`);
      for (const line of standingText()) assert.ok(!s.text.includes(line), `${file}: ${s.heading}`);
    }
  // TAGS.md is the owner's review notes, not playbook text. An unknown name is a typed input error.
  for (const name of ['TAGS.md', 'nope.md', '', '__proto__', 'constructor'])
    assert.throws(
      () => referenceFor(name),
      (e) => e instanceof PlaybookInputError && e.field === 'file' && /^Unknown playbook file\. Use one of: README\.md, build\.md, /.test(e.message),
      name,
    );
});

test('a step comes with the reference sections of its own file and of every file it names', () => {
  const where = (step: PlaybookStep) => referencesForStep(step).map((s) => `${s.file}: ${s.heading}`);
  const files = (step: PlaybookStep) => [...new Set(referencesForStep(step).map((s) => s.file))];
  // The validate · Chief brief step is in validate.md and names measure.md.
  const brief = stepById('validate-chief-brief');
  assert.deepEqual(files(brief), ['validate.md', 'measure.md']);
  assert.ok(where(brief).includes('measure.md: Daily brief (Chief, 120 words max)'));
  assert.deepEqual(referencesForStep(brief), [...referenceFor('validate.md'), ...referenceFor('measure.md')]);
  // The build brief says "format below": its own file holds the format.
  assert.ok(where(stepById('build-chief-brief')).includes('measure.md: Daily brief (Chief, 120 words max)'));
  // A step naming money.md gets all of money.md's sections, after its own file's.
  const refund = stepById('validate-chief-refund-request');
  assert.deepEqual(referencesForStep(refund), [...referenceFor('sell.md'), ...referenceFor('money.md')]);
  // Two files named: in the order named. The step's own file is not repeated when it names itself.
  assert.deepEqual(files(stepById('validate-chief-dm-line')), ['offer.md', 'defaults.md', 'sell.md']);
  assert.deepEqual(files(fake('sell.md', 'See sell.md, then offer.md and sell.md again.')), ['sell.md', 'offer.md']);
  // An exit, or README.md by name, adds the README's Stages, Cadence and Honest limit sections, and only those.
  const readme = ['README.md: Stages', 'README.md: Cadence (`next_due`, all `[D]`)', 'README.md: Honest limit'];
  for (const id of ['validate-chief-exit', 'build-chief-exit', 'sell-chief-exit']) assert.deepEqual(where(stepById(id)).slice(-3), readme, id);
  assert.deepEqual(where(fake('sell.md', 'Read README.md first.')).slice(-3), readme);
  assert.deepEqual(where(fake('sell.md', 'Read README.md at the exit.')).filter((w) => w.startsWith('README.md')), readme);
  assert.ok(!files(brief).includes('README.md'));
  // Unknown names, TAGS.md and a word that only looks like a file are ignored.
  const odd = fake('sell.md', 'See nope.md, TAGS.md, tags.md, constructor.md and the exitcondition.');
  assert.deepEqual(referencesForStep(odd), referenceFor('sell.md'));
  assert.deepEqual(referencesForStep(fake('gone.md', 'Nothing named.')), []);
  // Deterministic: the same step, the same list.
  for (const s of allSteps()) assert.deepEqual(referencesForStep(s), referencesForStep(s), s.id);
  // On a fixture playbook.
  const p = parsePlaybook(FIXTURE);
  assert.deepEqual(referencesForStep(fake('two.md', 'See one.md.'), p), p.references['one.md']);
});

// ---- L5: the cadence table as data ----

test('the run cadence of every role in every stage matches the README Cadence table', () => {
  const want: Record<Stage, Record<Role, RunCadence>> = {
    discover: { chief: 'daily', researcher: 'daily', cto: 'none', growth: 'none', cfo: 'none' },
    intake: { chief: 'daily', researcher: 'once', cto: 'on_handoff', growth: 'once', cfo: 'none' },
    validate: { chief: 'daily', researcher: 'weekly', cto: 'on_handoff', growth: 'daily', cfo: 'on_payment' },
    build: { chief: 'daily', researcher: 'none', cto: 'daily', growth: 'daily', cfo: 'weekly' },
    sell: { chief: 'daily', researcher: 'none', cto: 'weekly', growth: 'daily', cfo: 'weekly' },
    deliver: { chief: 'daily', researcher: 'none', cto: 'weekly', growth: 'daily', cfo: 'weekly' },
    killed: { chief: 'daily', researcher: 'none', cto: 'none', growth: 'none', cfo: 'none' },
  };
  assert.deepEqual(loadPlaybook().cadence, want);
  for (const stage of STAGES)
    for (const role of ROLES) {
      assert.equal(runCadence(stage, role), want[stage][role]);
      assert.ok(RUN_CADENCES.includes(runCadence(stage, role)));
      // A role with steps in a stage has a run there.
      if (stepsFor(stage, role).length) assert.notEqual(runCadence(stage, role), 'none', `${stage} · ${role}`);
    }
  assert.equal(runCadence('Build', ' CFO '), 'weekly');
  assert.throws(() => runCadence('launch', 'chief'), (e) => e instanceof PlaybookInputError && e.field === 'stage');
  // Against the table's own cells, read here without the loader.
  const lines = REAL['README.md'].split(/\r?\n/);
  const at = lines.findIndex((l) => l.startsWith('## Cadence'));
  const table = lines.slice(at + 1).filter((l) => l.startsWith('|')).slice(0, 7);
  assert.equal(table[0], '| Role | discover | intake | validate | build | sell | deliver | killed |');
  assert.equal(table[2], '| Researcher | daily | once per idea | weekly re-scan only if usage allows | – | – | – | – |');
  assert.equal(table[3], '| CFO | – | – | on payment | weekly books; credit scan once | weekly books | weekly books | – |');
  assert.equal(table[4], '| Chief | daily | daily | daily brief | daily brief | daily brief | daily brief | daily |');
  assert.equal(table[5], '| CTO | – | on handoff | on handoff | daily | weekly QA | weekly | – |');
  assert.equal(table[6], "| Growth | – | once | daily, drafts ready before the founder's sitting | daily | daily | daily | – |");
  // The fixture table, and the ways it can be wrong.
  const fixture = parsePlaybook(FIXTURE).cadence;
  assert.deepEqual([fixture.validate.chief, fixture.build.cto, fixture.validate.cfo, fixture.build.cfo, fixture.sell.cfo], ['daily', 'on_handoff', 'on_payment', 'weekly', 'none']);
  formatError({ ...FIXTURE, 'README.md': README.replace('| daily brief |', '| every day |') }, /cadence table cell for validate · chief names no cadence/);
  formatError({ ...FIXTURE, 'README.md': README.replace('| Growth | – | – | – | – | – | – | – |\n', '') }, /cadence table has no answer for discover · growth/);
  formatError({ ...FIXTURE, 'README.md': README.replace('## Cadence (`next_due`)', '## Rhythm') }, /no "Cadence" section/);
});

// ---- v1.1: tag words only= and who= ----

test('v1.1: a tag may carry only= and who=, and a wrong one is an error', () => {
  const two = (tag: string) => parsePlaybook({ ...FIXTURE, 'two.md': TWO.replace('{#two-first}', tag) }).steps.validate.chief.find((s) => s.id === 'two-first') as PlaybookStep;
  assert.deepEqual([two('{#two-first}').only, two('{#two-first}').who], [undefined, undefined]);
  assert.deepEqual(two('{#two-first only=master_plan,vague}').only, ['master_plan', 'vague']);
  assert.deepEqual(two('{#two-first who=growth,cto}').who, ['growth', 'cto']);
  const both = two('{#two-first only=narrow who=researcher}');
  assert.deepEqual([both.only, both.who, both.cadence, both.text], [['narrow'], ['researcher'], 'once', 'First of two.']);
  assert.deepEqual(two('{#two-first daily who=cfo}').who, ['cfo']);
  const bad = (tag: string, message: RegExp) => formatError({ ...FIXTURE, 'two.md': TWO.replace('{#two-first}', tag) }, message);
  bad('{#two-first only=huge}', /unknown class "huge"/);
  bad('{#two-first who=ceo}', /unknown role "ceo"/);
  bad('{#two-first only=vague only=narrow}', /only= twice/);
  bad('{#two-first daily only=vague}', /only= goes on a step done once/);
  bad('{#two-first if=vague}', /the tag is not valid/);
  bad('{#two-first only=}', /the tag is not valid/);
  // appliesTo: no only is every project; with only, the class must be known and listed.
  assert.deepEqual([appliesTo({}, null), appliesTo({}, 'vague'), appliesTo({ only: ['vague'] }, null), appliesTo({ only: ['vague'] }, 'vague'), appliesTo({ only: ['vague'] }, 'narrow')], [true, true, false, true, false]);
});

test('v1.1: the real intake steps branch by class and name who does each check', () => {
  const chief = stepsFor('intake', 'chief');
  const by = (id: string) => chief.find((s) => s.id === id) as PlaybookStep;
  assert.deepEqual(by('intake-chief-master-plan').only, ['master_plan']);
  assert.deepEqual(by('intake-chief-vague').only, ['vague']);
  assert.deepEqual(chief.filter((s) => s.only).map((s) => s.id), ['intake-chief-master-plan', 'intake-chief-vague']);
  assert.deepEqual(by('intake-chief-checks').who, ['researcher', 'growth', 'cto']);
  assert.deepEqual(by('intake-chief-vague').who, ['researcher']);
  const checks = by('intake-chief-checks').text;
  assert.match(checks, /\*Proven pain\* \(Researcher, X search\)/);
  assert.match(checks, /buyers nameable on X\* `\[D\]` \(Growth, X search\)/);
  assert.match(checks, /Do not search X yourself\./);
  assert.match(checks, /"Unknown" is allowed only after the role tried, with its searches listed\./);
  assert.match(by('intake-chief-classify').text, /intake_classified.*`master_plan`, `vague` or `narrow`/);
  // The facts step names the facts, where to look and what done is.
  const find = by('intake-chief-setup-find').text;
  for (const words of [/three closest things people already pay for, and their prices/, /by job title/, /One place those buyers gather/, /on the web/, /Done means/]) assert.match(find, words);
  // No step in any stage outside intake branches by class.
  for (const s of allSteps()) if (s.only) assert.match(s.id, /^intake-/, s.id);
  for (const s of allSteps()) assert.equal(/[\u2014]/.test(s.text), false, s.id);
});
