/**
 * v3.8 G-B verification M3: find's `record_missing` asked for "an answer on the one-liner" when the record's project
 * already held `one_liner` (saved with record set projects[].one_liner), and a form's one-liner field was not filled
 * from it. The one-liner answer kind read only saved answers; the project's own one-liner is the same fact.
 */
import { withoutFlag } from '../v5/fixtures/flags';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { replayFetch } from '../v5/fixtures/github';
import { programFixture } from '../v5/fixtures/program';
import { connectInstallation, saveInstallation } from '../v5/installations';
import { upsertProgram } from '../v5/programs';
import { linkInstallation, saveRecord, upsertBuilder } from './builders';
import { BuilderRecord, answerFor, approvePath, recordMissing } from './record';

after(() => sql().end());
const NOW = new Date('2026-11-30T12:00:00Z');
const ONE_LINER = 'Grants and hackathons matched to your project.';

/** The record as production held it: the project's one-liner and description saved as facts, no answers. */
const PROD = BuilderRecord.parse({
  person: { name: 'Jenil', email: 'jenil@example.com' },
  projects: [{
    id: 'earnkit', name: 'EarnKit', one_liner: ONE_LINER,
    description: 'EarnKit reads a project and finds what it can apply to. EarnKit has no BNB Chain deploy.',
    repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com',
  }],
});
const PROGRAM = programFixture({
  id: 'm3-one-liner-grant', title: 'One Line Grants',
  submission_requirements: [
    { key: 'project_name', label: 'Project name', type: 'text', required: true, from: 'project', kind: 'name', todo: 'a project name' },
    { key: 'tagline', label: 'One-line pitch', type: 'text', required: true, from: 'project', kind: 'one_liner', todo: 'a one-liner', max_chars: 140 },
    { key: 'problem', label: 'What problem do you solve?', type: 'text', required: true, from: 'project', kind: 'problem', todo: 'the problem' },
  ],
});

test("the project's one-liner is the one-liner answer for that project; a saved answer still wins; nothing else maps", () => {
  assert.deepEqual(answerFor(PROD, 'earnkit', 'one_liner'), { text: ONE_LINER, short: null });
  // Another project's (or no project's) form never takes it.
  assert.equal(answerFor(PROD, null, 'one_liner'), null);
  // The description is not the one-liner, nor any other answer.
  assert.equal(answerFor(PROD, 'earnkit', 'problem'), null);
  assert.equal(answerFor(BuilderRecord.parse({ projects: [{ id: 'earnkit', description: 'Long text.' }] }), 'earnkit', 'one_liner'), null);
  const saved = BuilderRecord.parse({ ...PROD, projects: [{ ...PROD.projects[0], answers: { one_liner: { text: 'Saved one-liner.', written_by: 'builder' } } }] });
  const answered = approvePath(saved, 'projects.earnkit.answers.one_liner', NOW);
  assert.equal(answerFor(answered, 'earnkit', 'one_liner')?.text, 'Saved one-liner.');
  const missing = recordMissing(PROD, { needs: [], kinds: ['one_liner', 'problem'], contact: false, traction: false });
  assert.ok(!missing.some((m) => /one-liner/.test(m)), missing.join(', '));
  assert.ok(missing.some((m) => /on the problem$/.test(m)), missing.join(', '));
});

test('G-B repro M3: find never asks for the one-liner the project holds, and fills the form field from it', () => withoutFlag('apply_ready', async () => {
  // v3.9.2: pins main's prose routing (the builder's answer); with `apply_ready` the agent drafts it (apply-flow-friction.test.ts).
  await upsertProgram(PROGRAM, 'api', NOW);
  const token = 'm3-' + Math.random();
  await saveInstallation(token, 'M3 Agent');
  const caller = (await connectInstallation(token))!;
  const b = await upsertBuilder({ github_id: 950_000 + Math.floor(Math.random() * 49_999), login: 'm3' + Math.random().toString(36).slice(2, 8), name: 'Jenil', avatar_url: null }, NOW);
  await linkInstallation(caller.id, b.id, NOW);
  await saveRecord(b.id, PROD, NOW);
  const rec = replayFetch('earnkit');
  const ctx = { installationId: caller.id, builderId: b.id, now: NOW, gh: rec.fetch };
  const P = { name: 'EarnKit', repo_url: 'https://github.com/earnkitai/earnkit', live_url: 'https://earnkit.com' };
  const list = (await mcpCall(ctx, 'find', { project: P, filter: { all: true } })).reply!;
  // The program's own kinds are read (the problem is still asked); the one-liner, in either wording, is not.
  const missing = list.record_missing as string[];
  assert.ok(missing.some((m) => /on the problem$/.test(m)), missing.join(', '));
  assert.ok(!missing.some((m) => /one-liner/.test(m)), missing.join(', '));
  const one = (await mcpCall(ctx, 'find', { project: P, program_id: PROGRAM.id })).reply!;
  const tagline = (one.fields as { key: string; from: string; value: string | null }[]).find((f) => f.key === 'tagline')!;
  assert.deepEqual([tagline.from, tagline.value], ['record', ONE_LINER]);
}));
