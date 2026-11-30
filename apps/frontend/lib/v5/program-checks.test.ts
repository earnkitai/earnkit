import { test } from 'node:test';
import assert from 'node:assert/strict';
import { programProblems } from './program-checks';
import { apiTextProblems } from './api-text';
import { programFixture } from './fixtures/program';

test('L1f-1 (v6.1.14): open_source needs a rule naming open source code, and defaults to false', () => {
  const NOW = new Date('2026-11-12T00:00:00Z');
  assert.equal(programFixture({ id: 'p-default' }).open_source, false);
  assert.deepEqual(programProblems(programFixture({ id: 'p-os', open_source: true, rules: ['The project must carry an OSI-approved open source license.'] }), NOW), []);
  assert.deepEqual(programProblems(programFixture({ id: 'p-os-rule', open_source: true, eligibility: [{ kind: 'rule', note: 'code under a free/libre license' }] }), NOW), []);
  assert.deepEqual(programProblems(programFixture({ id: 'p-bare', open_source: true }), NOW), ['open_source: true needs a rule naming open source code or its license']);
});

test('#12 (v6.1.15), L38-5 (v6.1.18): a money line needs a number, or words with "amount not stated" in the reward; never in the summary; the whole catalog passes', async () => {
  const NOW = new Date('2026-11-12T00:00:00Z');
  assert.deepEqual(programProblems(programFixture({ id: 'p-words', summary: 'milestone grants · rolling', reward: 'Milestone grants' }), NOW), [
    'summary: the money "milestone grants" needs a number, or the reward must say "amount not stated"',
  ]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-stated', summary: 'Milestone grants · rolling', reward: 'Milestone grants (amount not stated)' }), NOW), []);
  assert.deepEqual(programProblems(programFixture({ id: 'p-in-summary', summary: 'Milestone grants, amount not stated · rolling', reward: 'Milestone grants (amount not stated)' }), NOW), [
    'summary: the money "Milestone grants, amount not stated" never says "amount not stated"; the reward says it',
  ]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-number', summary: 'Up to 100% of the audit cost · rolling' }), NOW), []);
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { ProgramFile } = await import('./program-file');
  const dir = join(import.meta.dirname, '../../../../programs');
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 52, `${files.length}`);
  // Each file as of the day it was verified, or NOW if later: a file verified after NOW is not in the future then.
  for (const f of files) {
    const p = ProgramFile.parse(JSON.parse(readFileSync(join(dir, f), 'utf8')));
    assert.deepEqual(programProblems(p, new Date(Math.max(NOW.getTime(), Date.parse(`${p.verified_at}T00:00:00Z`)))), [], f);
  }
});

test('lane 22 (v6.1.15 fix round 1, I1): a money line in K or M is refused; full figures pass', () => {
  const NOW = new Date('2026-11-12T00:00:00Z');
  const full = (piece: string) => `summary: the money "${piece}" must be in full figures ("$100,000", never "$100K" or "$1M")`;
  assert.deepEqual(programProblems(programFixture({ id: 'p-k', summary: '$500K investment · rolling' }), NOW), [full('$500K investment')]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-m', summary: 'up to $1M · rolling' }), NOW), [full('up to $1M')]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-arb', summary: 'Incentives, plus 200K ARB · rolling' }), NOW), [full('Incentives, plus 200K ARB')]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-full', summary: '$500,000 investment · rolling' }), NOW), []);
});

test('Task 1 N1 (v6.1.15 fix round 1, M3): the program write lints a requirement\'s need text', () => {
  const base = programFixture({ id: 'p-need' });
  const req = base.submission_requirements[0];
  assert.deepEqual(apiTextProblems({ ...base, submission_requirements: [{ ...req, need: 'Kiro write-up' }] }).filter((p) => p.includes('.need')), []);
  const bad = apiTextProblems({ ...base, submission_requirements: [{ ...req, need: 'Kiro\u202ewrite-up' }] });
  assert.ok(bad.some((p) => p.startsWith('submission_requirements.0.need:')), JSON.stringify(bad));
});

test('FR-6 (v6.1.15): rules and eligibility notes in K or M are refused; the catalog\'s rules are in full figures', () => {
  const NOW = new Date('2026-11-12T00:00:00Z');
  assert.deepEqual(programProblems(programFixture({ id: 'p-rule-k', rules: ['Deal: up to $1M on a SAFE.'] }), NOW), ['rules.0: money must be in full figures ("$100,000", never "$100K")']);
  assert.deepEqual(programProblems(programFixture({ id: 'p-note-k', eligibility: [{ kind: 'users', note: 'at least $1M in balances' }] }), NOW), ['eligibility.0.note: money must be in full figures ("$100,000", never "$100K")']);
  assert.deepEqual(programProblems(programFixture({ id: 'p-rule-full', rules: ['Deal: up to $1,000,000 on a SAFE.'] }), NOW), []);
});

test('L21-2 (v6.1.16): a closed program carries no open-window sentence; the same file active passes', () => {
  const NOW = new Date('2026-11-12T00:00:00Z');
  const rules = ['Applications are open until Dec 6.', 'Winners are named in January.'];
  assert.deepEqual(programProblems(programFixture({ id: 'p-closed-open', status: 'closed', summary: 'Up to $5,000', rules }), NOW), [
    'status: a closed program carries no open-window sentence: "Applications are open until Dec 6."',
  ]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-active-open', status: 'active', rules }), NOW), []);
  assert.deepEqual(
    programProblems(programFixture({ id: 'p-closed-desc', status: 'closed', summary: 'Up to $5,000', description: 'A grant. Apply now on the portal.' }), NOW),
    ['status: a closed program carries no open-window sentence: "Apply now on the portal."'],
  );
  assert.deepEqual(programProblems(programFixture({ id: 'p-closed-past', status: 'closed', summary: 'Up to $5,000', rules: ['SR008 applications ran October 12 to November 1, 2026, 11:59 PM PT.'] }), NOW), []);
});

test('fix round 1 (v6.1.16): a closed program carries no present rolling sentence and no rolling summary; the past passes', () => {
  const NOW = new Date('2026-11-12T00:00:00Z');
  const rules = ['Rolling: proposals are reviewed on a rolling basis and there is no fixed deadline.'];
  assert.deepEqual(programProblems(programFixture({ id: 'p-closed-rolling', status: 'closed', summary: 'Up to $5,000', rules }), NOW), [
    'status: a closed program carries no rolling-window sentence: "Rolling: proposals are reviewed on a rolling basis and there is no fixed deadline."',
  ]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-closed-nofixed', status: 'closed', summary: 'Up to $5,000', description: 'A grant. There is no fixed deadline.' }), NOW), [
    'status: a closed program carries no rolling-window sentence: "There is no fixed deadline."',
  ]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-active-rolling', status: 'active', rules }), NOW), []);
  assert.deepEqual(programProblems(programFixture({ id: 'p-closed-past', status: 'closed', summary: 'Up to $5,000', rules: ['Proposals were reviewed on a rolling basis, with no fixed deadline.'] }), NOW), []);
  assert.deepEqual(programProblems(programFixture({ id: 'p-closed-summary', status: 'closed', summary: 'Up to $5,000 · rolling' }), NOW), ['summary: a closed program is not rolling']);
});

test('L1h-1 (v6.1.16): K or M in a description, reward, past round or todo is refused (any case); a requirement label is the program\'s own', async () => {
  const NOW = new Date('2026-11-12T00:00:00Z');
  const msg = (path: string) => `${path}: money must be in full figures ("$100,000", never "$100K")`;
  const round = { label: 'Round one: $325k to 9 projects', source_url: 'https://example.org/r' };
  assert.deepEqual(programProblems(programFixture({ id: 'p-d', description: 'Invests $100K per team.' }), NOW), [msg('description')]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-r', reward: 'Up to 2M ARB' }), NOW), [msg('reward')]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-p', past_rounds: [round] }), NOW), [msg('past_rounds.0.label')]);
  const req = { key: 'path', label: 'What is the path to $10M?', type: 'text', required: true, from: 'builder', kind: 'what_next', todo: 'your path to $10M' } as const;
  assert.deepEqual(programProblems(programFixture({ id: 'p-t', submission_requirements: [req] }), NOW), [msg('submission_requirements.0.todo')]);
  // The program's own question keeps its wording.
  assert.deepEqual(programProblems(programFixture({ id: 'p-l', submission_requirements: [{ ...req, todo: 'your path to $10,000,000' }] }), NOW), []);
  // The whole catalog passes.
  const { readProgramFiles } = await import('./programs-sync');
  const { findProgramsDir } = await import('./programs-api');
  assert.deepEqual(readProgramFiles(findProgramsDir()!, NOW).invalid, []);
});

test('L24-25 (v6.1.16 Task 11): EarnKit\'s own files never use the copy-rule words; a third party\'s wording passes', async () => {
  const { programFixture } = await import('./fixtures/program');
  const base = programFixture({ id: 'l24-own', title: 'Own Campaign' });
  const req = { key: 'contracts', label: 'Contract addresses to score', type: 'text' as const, required: true, kind: 'other' as const, todo: 'your token address', from: 'project' as const };
  const own = programProblems({ ...base, organizer: 'EarnKit', submission_requirements: [req] } as never);
  assert.ok(own.some((p) => p.startsWith('submission_requirements.0.label: ')), own.join('\n'));
  assert.ok(own.some((p) => p.startsWith('submission_requirements.0.todo: ')), own.join('\n'));
  const theirs = programProblems({ ...base, organizer: 'Some Foundation', submission_requirements: [req] } as never);
  assert.ok(!theirs.some((p) => /copy never says/.test(p)), theirs.join('\n'));
});

test('L1h-8 (v6.1.16 Task 15): a required field\'s need (or the todo standing in for it) holds no "and"; every catalog file passes', async () => {
  const NOW = new Date('2026-11-12T00:00:00Z');
  const req = (over: Record<string, unknown>) => ({ key: 'q1', label: 'Question one', type: 'text', required: true, from: 'builder', kind: 'other', ...over });
  const p = (over: Record<string, unknown>) => programProblems(programFixture({ id: 'p-need', submission_requirements: [req(over)] as never }), NOW);
  assert.deepEqual(p({ todo: 'the problem and your solution' }), ['submission_requirements.q1.need: one need, no "and"; use "with" or split the field']);
  assert.deepEqual(p({ todo: 'the problem and your solution', need: 'problem with your solution' }), []);
  assert.deepEqual(p({ todo: 'the chains you use', need: 'chains and tools' }), ['submission_requirements.q1.need: one need, no "and"; use "with" or split the field']);
  assert.deepEqual(p({ required: false, todo: 'a and b' }), []);
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../../../../programs/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const file = JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as { submission_requirements: { required: boolean; need?: string; todo?: string; key: string }[] };
    for (const r of file.submission_requirements.filter((x) => x.required)) assert.doesNotMatch(r.need ?? r.todo ?? '', / and /, `${f} ${r.key}`);
  }
});

test('L1i-10 (v6.1.16.1): a figure beside "million" or "billion" is refused in any field; FLOSS/fund and HeroDevs read full figures', async () => {
  const NOW = new Date('2026-11-12T00:00:00Z');
  const msg = (path: string) => `${path}: money must be in full figures ("$1,000,000", never "$1 million")`;
  assert.deepEqual(programProblems(programFixture({ id: 'p-w', description: 'A fund for open source, $1 million a year.' }), NOW), [msg('description')]);
  assert.deepEqual(programProblems(programFixture({ id: 'p-w2', rules: ['A fresh $1.5 Billion was planned.'] }), NOW), [msg('rules.0')]);
  // Words with no figure beside them are not money ("billion-dollar companies").
  assert.deepEqual(programProblems(programFixture({ id: 'p-w3', description: 'Founders of billion-dollar companies mentor you.' }), NOW), []);
  const { readFileSync } = await import('node:fs');
  const read = (id: string) => JSON.parse(readFileSync(new URL(`../../../../programs/${id}.json`, import.meta.url), 'utf8')) as { description: string; rules: string[] };
  const floss = read('floss-fund-zerodha');
  assert.ok(floss.description.startsWith("Zerodha's fund for Free and Open Source projects, $1,000,000 a year."), floss.description);
  assert.ok(floss.rules.some((r) => r.endsWith('A fresh $1,000,000 was planned for 2026.')));
  assert.ok(read('herodevs-sustainability-fund').description.startsWith("HeroDevs' $20,000,000 fund for maintainers of open source developer tools "));
});

test('L35-19 (v6.1.17): active with a starts_at in the future is refused; upcoming with it, or active once started, passes', () => {
  const at = new Date('2026-11-12T12:00:00Z');
  assert.deepEqual(programProblems(programFixture({ id: 'k-activefuturestart', status: 'active', starts_at: '2026-11-17T12:00:00Z' }), at), [
    'status: active with starts_at 2026-11-17T12:00:00Z in the future; write upcoming',
  ]);
  assert.deepEqual(programProblems(programFixture({ id: 'k-upcoming', status: 'upcoming', opens_note: 'Opens on 17 November', starts_at: '2026-11-17T12:00:00Z' }), at), []);
  assert.deepEqual(programProblems(programFixture({ id: 'k-started', status: 'active', starts_at: '2026-11-12T12:00:00Z' }), at), []);
});

test('L30-15 (v6.1.17): an ends_at offset that is not the zone\'s at that instant is refused', () => {
  const at = new Date('2026-11-12T00:00:00Z');
  const ny = (ends_at: string) => programProblems(programFixture({ id: 'l30-dst', tz: 'America/New_York', ends_at }), at);
  assert.deepEqual(ny('2026-11-01T23:59:00-04:00'), ["ends_at: offset -04:00 is not America/New_York's at that time (-05:00)"]);
  assert.deepEqual(ny('2026-11-01T23:59:00-05:00'), []);
  assert.deepEqual(ny('2026-10-31T23:59:00-04:00'), []);
  assert.deepEqual(ny('2026-12-04T23:59:00Z'), ["ends_at: offset +00:00 is not America/New_York's at that time (-05:00)"]);
  assert.deepEqual(programProblems(programFixture({ id: 'l30-utc', tz: 'UTC', ends_at: '2026-12-06T23:59:59Z' }), at), []);
  assert.deepEqual(programProblems(programFixture({ id: 'l30-ist', tz: 'Asia/Kolkata', ends_at: '2026-12-06T23:59:00+05:30' }), at), []);
  assert.deepEqual(programProblems(programFixture({ id: 'l30-none', ends_at: '2026-12-06T23:59:00-04:00' }), at), []);
});

test('L18-2 (v6.1.18): an open source file never also carries the public repo or its license as a rule item; the catalog has none', async () => {
  const NOW = new Date('2026-11-11T00:00:00Z');
  const REFUSAL = "eligibility: the public repo is the open_source flag's step; drop the rule item";
  const rules = ['Submit a public code repo with a visible open source license.'];
  for (const note of ['a public code repo with a visible open source license', 'a clear open source license on the repo', 'an OSI-approved open source license', 'a public repository under an OSI-approved license'])
    assert.deepEqual(programProblems(programFixture({ id: 'p-dup', open_source: true, rules, eligibility: [{ kind: 'rule', note }] }), NOW), [REFUSAL], note);
  // Task 9 (v6.1.18, Task 2 review minor): a keyworded rule item too.
  assert.deepEqual(programProblems(programFixture({ id: 'p-kw', open_source: true, rules, eligibility: [{ kind: 'rule', note: 'a public repo built on the Acme open source SDK license', keywords: ['acme'] }] }), NOW), [REFUSAL]);
  // v6.1.18 merge with L38-27 (Task 11): a license rule the repo read settles is not the flag's step.
  assert.deepEqual(programProblems(programFixture({ id: 'p-check', open_source: true, rules, eligibility: [{ kind: 'rule', note: 'a public code repo with a visible open source license', check: 'license' }] }), NOW), []);
  // The flag off, or a rule about something else: no refusal.
  assert.deepEqual(programProblems(programFixture({ id: 'p-off', rules, eligibility: [{ kind: 'rule', note: 'a public code repo with a visible open source license' }] }), NOW), []);
  assert.deepEqual(programProblems(programFixture({ id: 'p-other', open_source: true, rules, eligibility: [{ kind: 'rule', note: 'an active GitHub Sponsors profile for the maintainer' }] }), NOW), []);
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = join(import.meta.dirname, '../../../../programs');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')))
    assert.ok(!programProblems(JSON.parse(readFileSync(join(dir, f), 'utf8')), NOW).includes(REFUSAL), f);
});
