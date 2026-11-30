/**
 * v3.8 G-B H (2), `form` on: a field the record answers is filled from it, never asked. G-B (reproduced at the run's
 * clock, linked, preview flags on): Entrepreneurs First's required "Personal webpage (e.g. LinkedIn)" was asked although
 * the record held person.linkedin; Arbitrum Mentorship's required "Have you raised funds for this project before?" was
 * asked although the record held company.raised_usd, while its "If you haven't raised funds ... explain why not" was
 * filled with "$2,650,000" (and Arbitrum Security's burn rate and runway fields the same).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prefill } from './prefill';
import { reportOnlyFacts } from './repo-facts';
import { parseProject } from './project-input';
import { ProgramFile } from './program-file';
import type { ProgramRow } from './programs';
import { withFlagPreview } from './flags';
import { withoutFlag } from './fixtures/flags';
import { parseRecord } from '../v6/record';

const NOW = new Date('2026-11-30T00:50:00Z');
const fromFile = (slug: string): ProgramRow => {
  const file = ProgramFile.parse(JSON.parse(readFileSync(join(import.meta.dirname, '../../../../programs', `${slug}.json`), 'utf8')));
  return { id: file.id, file, source: 'file', created_at: NOW, updated_at: NOW, verified_at: null, stale_since: null };
};
const project = parseProject({ name: 'EarnKit', description: 'An AI agent that finds grants.', repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com' });
assert.ok(project.ok);
const facts = reportOnlyFacts(project.project);
const LINKEDIN = 'https://www.linkedin.com/in/jenilthakker/';
const record = parseRecord({
  person: { name: 'Jenil Thakker', email: 'j@earnkit.com', x: 'jenilt', linkedin: LINKEDIN, based_country: 'US' },
  team: [{ name: 'Jenil Thakker', role: 'Founder & CEO', github: 'jenil04' }],
  company: { name: 'Tokenfi Inc.', incorporated: true, jurisdiction: 'Delaware', stage: 'building', raised_usd: 2650000 },
  projects: [{ id: 'earnkit', name: 'EarnKit', repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com' }],
  meta: Object.fromEntries(['person.linkedin', 'company.raised_usd'].map((k) => [k, { set_by: 'agent', set_at: '2026-11-30T00:40:00.000Z' }])),
});
const rec = { record, projectId: 'earnkit', verifiedUsage: null };
const fieldsOf = (slug: string) => Object.fromEntries(prefill(fromFile(slug), facts, rec).fields.map((f) => [f.key, f]));
const on = <T>(fn: () => T): T => withFlagPreview(true, fn);

test('G-B H repro: EF\'s "Personal webpage (e.g. LinkedIn)" is the record\'s LinkedIn, not a question', () => {
  const by = on(() => fieldsOf('entrepreneurs-first-us'));
  assert.equal(by.personal_webpage.from, 'record');
  assert.equal(by.personal_webpage.value, LINKEDIN);
});

test('every own-LinkedIn field in the catalog fills from the record; another founder\'s never does', () => {
  for (const [slug, key] of [['antler-us-residency', 'linkedin'], ['spc-founder-fellowship-spring-2027', 'linkedin'], ['base-ecosystem-fund', 'founder_linkedin'], ['arbitrum-security-program', 'founder1_linkedin'], ['github-secure-open-source-fund', 'linkedin']] as const) {
    const by = on(() => fieldsOf(slug));
    const f = by[key] ?? Object.values(by).find((x) => /linkedin/i.test(x.label) && !/2nd|team/i.test(x.label));
    assert.ok(f, `${slug}: ${Object.keys(by).join(', ')}`);
    assert.equal(f.value, LINKEDIN, `${slug} ${f.key}`);
    assert.equal(f.from, 'record', `${slug} ${f.key}`);
  }
  const team = on(() => fieldsOf('filecoin-open-grants'));
  assert.ok(!Object.values(team).some((f) => /team member linkedin/i.test(f.label) && f.value === LINKEDIN));
});

test('G-B H repro: "Have you raised funds" reads Yes from the record\'s raised money; "why not" is never the amount', () => {
  const by = on(() => fieldsOf('arbitrum-mentorship-cohort-2'));
  assert.equal(by.raised_before.value, 'Yes');
  assert.equal(by.raised_before.from, 'record');
  assert.equal(by.raised_details.value, '$2,650,000');
  assert.notEqual(by.not_raised_why.value, '$2,650,000');
  assert.notEqual(by.not_raised_why.from, 'record');
});

test('the raised amount never fills a burn rate, runway or cash-on-hand field', () => {
  const by = on(() => fieldsOf('arbitrum-security-program'));
  for (const f of Object.values(by).filter((x) => /burn|runway|money does the company have/i.test(x.label))) {
    assert.notEqual(f.value, '$2,650,000', f.label);
    assert.notEqual(f.from, 'record', f.label);
  }
});

test('a raised record of 0 answers No; no raised money in the record leaves the choice to the builder', () => {
  const zero = parseRecord({ ...record, company: { ...record.company, raised_usd: 0 } });
  const by0 = on(() => Object.fromEntries(prefill(fromFile('arbitrum-mentorship-cohort-2'), facts, { ...rec, record: zero }).fields.map((f) => [f.key, f])));
  assert.equal(by0.raised_before.value, 'No');
  const none = parseRecord({ ...record, company: { name: 'Tokenfi Inc.' } });
  const byN = on(() => Object.fromEntries(prefill(fromFile('arbitrum-mentorship-cohort-2'), facts, { ...rec, record: none }).fields.map((f) => [f.key, f])));
  assert.equal(byN.raised_before.value, null);
});

test('form off: main\'s fills (LinkedIn asked, the raised choice asked)', async () => {
  const by = await withoutFlag('form', () => fieldsOf('entrepreneurs-first-us'));
  assert.notEqual(by.personal_webpage.from, 'record');
  const ab = await withoutFlag('form', () => fieldsOf('arbitrum-mentorship-cohort-2'));
  assert.notEqual(ab.raised_before.from, 'record');
});
