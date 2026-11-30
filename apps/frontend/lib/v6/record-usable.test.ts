/**
 * v3.8 G-B A: a record the builder's own agent saves is usable at once (`form` on): G-B saved 3 answers and 38 facts,
 * then find filled nothing from the record (from_record 0) and named every answer as waiting for approval at /me.
 * And a save that wrote no row never says saved.
 */
import { after, afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { programFixture } from '../v5/fixtures/program';
import { connectInstallation, saveInstallation } from '../v5/installations';
import { recordValue } from '../v5/prefill';
import { upsertProgram } from '../v5/programs';
import { getRecord, linkInstallation, saveRecord, upsertBuilder, withRecord } from './builders';
import { EMPTY_RECORD, answerFor, mergeRecord, recordItems, unapprovedSince } from './record';
import { savedLine, waitingAnswers } from './record-tool';

after(() => sql().end());

const NOW = new Date('2026-11-30T00:48:00Z');
let flags: string | undefined;
beforeEach(() => {
  flags = process.env.EARNKIT_FLAGS;
});
afterEach(() => {
  if (flags === undefined) delete process.env.EARNKIT_FLAGS;
  else process.env.EARNKIT_FLAGS = flags;
});
const formOn = () => (process.env.EARNKIT_FLAGS = 'form');
const formOff = () => (process.env.EARNKIT_FLAGS = '');

const PROGRAM = programFixture({
  id: 'gb-a-grant',
  title: 'GB A Grant',
  submission_requirements: [
    { key: 'project_name', label: 'Project name', type: 'text', required: true, from: 'project', kind: 'name', todo: 'a project name' },
    { key: 'problem', label: 'What problem do you solve?', type: 'text', required: true, from: 'project', kind: 'problem', todo: 'the problem' },
    { key: 'email', label: 'Email', type: 'email', required: true, from: 'builder', kind: 'contact', todo: 'your email' },
  ],
});

let gh = 880_000;
async function linked() {
  const token = 'gb-a-' + Math.random();
  await saveInstallation(token, 'Jenil AI');
  const id = (await connectInstallation(token))!.id;
  const b = await upsertBuilder({ github_id: ++gh, login: 'jenil' + gh, name: 'Jenil', avatar_url: null }, NOW);
  await linkInstallation(id, b.id, NOW);
  return { installationId: id, builderId: b.id, now: NOW };
}
const SET = {
  person: { name: 'Jenil Thakker', email: 'j@earnkit.com' },
  answers: { problem: { text: 'Builders lose weeks finding and filling grant forms.' } },
  projects: [{ id: 'earnkit', name: 'EarnKit', live_url: 'https://earnkit.com' }],
};

test('form on: an answer the agent saved fills the form at once; nothing is said to wait for approval', async () => {
  formOn();
  await upsertProgram(PROGRAM, 'file', NOW);
  const ctx = await linked();
  const set = await mcpCall(ctx, 'record', { set: SET });
  assert.equal(set.isError, false, set.text);
  const show = set.reply!.show_to_builder as string;
  assert.match(show, /^Saved 1 answer and \d+ facts\.$/);
  assert.doesNotMatch(show + (set.reply!.agent_note as string), /approv/i);

  const get = await mcpCall(ctx, 'record', { get: true });
  assert.doesNotMatch(get.reply!.show_to_builder as string, /approv/i);
  const answers = (get.reply!.summary as { answers: { kind: string }[] }).answers;
  assert.deepEqual(answers.map((a) => a.kind), ['problem']);

  // The G-B symptom: find filled nothing from the record. Now the answer and the email come from it.
  const f = await mcpCall(ctx, 'find', { program_id: PROGRAM.id, project: { name: 'EarnKit' }, project_id: 'earnkit' });
  assert.equal(f.isError, false, f.text);
  const p = f.reply! as unknown as { fields: { key: string; from: string; value?: string }[] };
  const problem = p.fields.find((x) => x.key === 'problem')!;
  assert.equal(problem.from, 'record', JSON.stringify(problem));
  assert.equal(problem.value, SET.answers.problem.text);
  assert.equal(p.fields.filter((x) => x.from === 'record').length, 2, JSON.stringify(p.fields));
  assert.doesNotMatch(f.text, /wait for your approval|an approved answer/);
});

test('form on: the record, prefill and the waiting count read a saved answer as usable', async () => {
  formOn();
  const r = mergeRecord(EMPTY_RECORD, { ...SET, traction: { line_pre_launch: '40 builders on the waitlist.' }, company: { raised_usd: 5000 } }, 'agent', NOW).record;
  assert.equal(answerFor(r, 'earnkit', 'problem')?.text, SET.answers.problem.text);
  assert.equal(waitingAnswers(r), 0);
  assert.equal(unapprovedSince(r, null), 0);
  const items = recordItems(r, { needs: [], kinds: ['problem', 'solution'] });
  assert.deepEqual(items.missing, ['an answer on the solution']);
  const traction = { key: 't', label: 'Traction', type: 'text', required: true, from: 'project', kind: 'traction', todo: 'traction' } as const;
  assert.equal(recordValue(traction, { record: r, projectId: 'earnkit', verifiedUsage: null })?.value, '40 builders on the waitlist.');
  assert.equal(savedLine({ answers: 2, facts: 3 }, [], 0), 'Saved 2 answers and 3 facts.');
});

test('form on: a builder who said no to filling on the form gets nothing filled from saved answers', async () => {
  formOn();
  const r = mergeRecord(EMPTY_RECORD, SET, 'agent', NOW).record;
  const no = { ...r, consent: { fill: false, submit: false, list: false, corpus: false, adult: true, at: NOW.toISOString(), version: 'v1' } };
  assert.equal(answerFor(no, 'earnkit', 'problem'), null);
});

test('form off: unchanged, a saved answer waits for approval on /me', async () => {
  formOff();
  const r = mergeRecord(EMPTY_RECORD, SET, 'agent', NOW).record;
  assert.equal(answerFor(r, 'earnkit', 'problem'), null);
  assert.equal(waitingAnswers(r), 1);
  assert.equal(savedLine({ answers: 1, facts: 3 }, [], 0), 'Saved 1 answer and 3 facts. Approve the answer at earnkit.com/me and it goes into drafts.');
});

test('a save with no builder row to write never says saved', async () => {
  const ctx = await linked();
  await sql()`DELETE FROM builders WHERE id = ${ctx.builderId}`;
  await assert.rejects(saveRecord(ctx.builderId, EMPTY_RECORD, NOW), /no builder row/);
  const w = await withRecord(ctx.builderId, NOW, (cur) => ({ record: cur, result: null }));
  assert.equal(w.broken, true);
  const set = await mcpCall(ctx, 'record', { set: SET });
  assert.doesNotMatch(set.reply!.show_to_builder as string, /^Saved/);
  assert.deepEqual(await getRecord(ctx.builderId), EMPTY_RECORD);
});

test('form on: /me lists nothing as waiting for the builder; off, the saved answer waits there', async () => {
  const { pendingApprovals } = await import('./me-view');
  const r = mergeRecord(EMPTY_RECORD, SET, 'agent', NOW).record;
  formOn();
  assert.deepEqual(pendingApprovals(r), []);
  formOff();
  assert.deepEqual(pendingApprovals(r).map((x) => x.path), ['answers.problem']);
});
