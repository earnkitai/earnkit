/**
 * #159: person.telegram, a Telegram handle stored bare (no @, no t.me link). The record keeps it, the draft check takes
 * a t.me link of it as the builder's own, and a form field asking a Telegram handle fills from it instead of asking.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EMPTY_RECORD, mergeRecord, parseRecord, type BuilderRecord } from './record';
import { ownHandles, ownLink } from './draft-facts';
import { checkDraft } from './draft-check';
import { programFixture } from '../v5/fixtures/program';
import { prefill, recordValue } from '../v5/prefill';
import { reportOnlyFacts } from '../v5/repo-facts';
import { parseProject } from '../v5/project-input';
import { ProgramFile, type SubmissionRequirement } from '../v5/program-file';
import type { ProgramRow } from '../v5/programs';
import { ME_LABELS } from '../v5/site-copy';
import { RecordAdvertised } from './record-tool';

const NOW = new Date('2026-11-30T12:00:00Z');
const merge = (patch: unknown, cur = EMPTY_RECORD) => mergeRecord(cur, patch, 'builder', NOW);

test('person.telegram: "@jenil04", "jenil04" and t.me or telegram.me links all save as the bare handle', () => {
  for (const given of ['@jenil04', 'jenil04', ' jenil04 ', 'https://t.me/jenil04', 'http://t.me/jenil04/', 't.me/jenil04', 'https://telegram.me/jenil04', 'https://www.t.me/@jenil04?start=1']) {
    const { record, problems } = merge({ person: { telegram: given } });
    assert.deepEqual(problems, [], given);
    assert.equal(record.person.telegram, 'jenil04', given);
  }
  const saved = merge({ person: { telegram: '@jenil04' } }).record;
  assert.equal(parseRecord(JSON.parse(JSON.stringify(saved))).person.telegram, 'jenil04');
});

test('person.telegram: a value that is no Telegram handle is refused by itself, the rest of the patch kept', () => {
  for (const bad of ['jen', 'jenil 04', 'https://x.com/jenil04', 'https://t.me/joinchat/abc', 'a'.repeat(33)]) {
    const { record, problems } = merge({ person: { telegram: bad, name: 'Jenil' } });
    assert.equal(record.person.telegram, undefined, bad);
    assert.equal(record.person.name, 'Jenil', bad);
    assert.ok(problems.some((p) => p.startsWith('person.telegram: ')), `${bad}: ${problems.join(' | ')}`);
  }
});

test('person.telegram is in the record tool input and has a /me label', () => {
  // The advertised input strips a key it does not list, so an agent would never see the field.
  assert.equal(RecordAdvertised.parse({ set: { person: { telegram: '@jenil04' } } }).set?.person?.telegram, '@jenil04');
  assert.equal(ME_LABELS['person.telegram' as keyof typeof ME_LABELS], 'Telegram');
});

const owner: BuilderRecord = parseRecord({
  person: { name: 'Jenil Thakker', x: 'jenilt', telegram: 'jenil04' },
  projects: [{ id: 'earnkit', name: 'EarnKit', repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com' }],
});

test('draft check: a t.me or telegram.me link of the record\'s Telegram handle is the builder\'s own; an unknown one is not', () => {
  const own = ownHandles(owner);
  for (const link of ['https://t.me/jenil04', 'https://telegram.me/jenil04', 'https://t.me/Jenil04']) assert.equal(ownLink(link, own), true, link);
  assert.equal(ownLink('https://t.me/somebodyelse', own), false);

  const program = programFixture({
    id: 'tg-check', title: 'Orbit Builder Grants', organizer: 'Orbit Labs',
    submission_requirements: [{ key: 'pitch', label: 'Pitch', type: 'text', required: false, from: 'project', kind: 'one_liner' }] as never,
  });
  const kinds = (pitch: string) => checkDraft(program, { pitch }, owner, { now: NOW }).problems.map((p) => `${p.kind}:${p.detail}`);
  assert.deepEqual(kinds('EarnKit for Orbit Builder Grants. Reach me at https://t.me/jenil04'), []);
  assert.ok(kinds('EarnKit for Orbit Builder Grants. Reach me at https://t.me/somebodyelse').includes('unsupported_link:https://t.me/somebodyelse'));
});

const fromFile = (slug: string): ProgramRow => {
  const file = ProgramFile.parse(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../programs', `${slug}.json`), 'utf8')));
  return { id: file.id, file, source: 'file', created_at: NOW, updated_at: NOW, verified_at: null, stale_since: null };
};
const project = parseProject({ name: 'EarnKit', description: 'An AI agent that finds grants.', repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com' });
assert.ok(project.ok);
const facts = reportOnlyFacts(project.project);
const rec = { record: owner, projectId: 'earnkit', verifiedUsage: null };

test('prefill: each catalog Telegram field fills from the record, in the shape the form asks', () => {
  for (const [slug, key, want] of [
    ['arbitrum-mentorship-cohort-2', 'telegram', 'https://t.me/jenil04'], // a url field: "A t.me link"
    ['base-ecosystem-fund', 'founder_telegram', '@jenil04'], // "A handle starting with @, or a t.me link."
    ['solana-incubator-cohort-6', 'telegram', 'jenil04'], // "Your Telegram username"
    ['ethereum-security-subsidy-program', 'contact_telegram', '@jenil04'],
  ] as const) {
    const out = prefill(fromFile(slug), facts, rec);
    const f = out.fields.find((x) => x.key === key);
    assert.ok(f, `${slug}.${key}`);
    assert.equal(f.from, 'record', `${slug}.${key}`);
    assert.equal(f.value, want, `${slug}.${key}`);
    assert.ok(!out.need_you.some((n) => /telegram/i.test(n)), `${slug}: ${out.need_you.join(' | ')}`);
  }
});

const field = (label: string, o: Partial<SubmissionRequirement> = {}) =>
  ({ key: label.toLowerCase().replace(/\W+/g, '_'), label, type: 'text', required: true, from: 'builder', kind: 'contact', ...o }) as SubmissionRequirement;

test('prefill: a TG handle field fills; another founder\'s, the team\'s or a group\'s Telegram never does; none without a handle', () => {
  assert.deepEqual(recordValue(field('TG handle'), rec), { value: '@jenil04', prose: false });
  assert.deepEqual(recordValue(field('Telegram', { kind: 'links', type: 'url' }), rec), { value: 'https://t.me/jenil04', prose: false });
  for (const label of ['Co-founder Telegram', 'Founder 2: Telegram', 'Team members\' Telegram handles', 'Project Telegram group', 'Telegram channel link']) assert.equal(recordValue(field(label), rec), null, label);
  assert.equal(recordValue(field('Telegram'), { ...rec, record: parseRecord({ person: { name: 'Jenil Thakker' } }) }), null);
});

test('missing: a required Telegram field is asked without person.telegram and dropped once it is set', () => {
  const bare = parseRecord({ ...owner, person: { name: 'Jenil Thakker', x: 'jenilt' } });
  const asked = prefill(fromFile('arbitrum-mentorship-cohort-2'), facts, { ...rec, record: bare }).need_you;
  assert.ok(asked.some((n) => /telegram/i.test(n)), asked.join(' | '));
  const now = prefill(fromFile('arbitrum-mentorship-cohort-2'), facts, rec).need_you;
  assert.ok(!now.some((n) => /telegram/i.test(n)), now.join(' | '));
});
