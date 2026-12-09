/**
 * Brain v1.1, review fixes: a stopped project that never passed intake does not come back at validate; a project
 * with no class is told to come back in an hour; only the Chief classes an idea; a new class closes the open runs of
 * steps that no longer apply; a blocked run of an earlier stage entry stays closed; the picked idea is read like a
 * new project's idea.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { NO_KIND_NOTE, SUPERSEDED, checkin, type CheckinReply } from './checkin';
import { KIND_CHIEF_ONLY, NEVER_VALIDATED, NO_PICKED_IDEA } from './guards';
import { stepsFor, type Role, type Stage } from './playbook';
import { newPaymentTag } from './projects';
import { report, type ReportReply } from './report';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

const NOW = new Date('2026-12-09T12:00:00Z');
const HOUR = 3_600_000;
const MIN = 60_000;
const at = (ms: number): Date => new Date(NOW.getTime() + ms);
let n = 0;
type Seeded = { builderId: number; id: string; slug: string };
async function seed(stage: Stage, flags: Record<string, unknown> = { intake_kind: 'narrow' }): Promise<Seeded> {
  n++;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${910000 + n}, ${'brain-v11c-' + n}) RETURNING id`;
  const slug = `v11c-${stage}-${n}`;
  const [p] = await sql()`
    INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at, idea_raw, flags)
    VALUES (${b.id}, ${slug}, ${newPaymentTag()}, ${stage}, ${at(-HOUR)}, 'an idea', ${sql().json(flags as never)}) RETURNING id`;
  return { builderId: b.id as number, id: p.id as string, slug };
}
const check = async (p: Seeded, role: Role, now: Date = NOW): Promise<CheckinReply> => {
  const r = await checkin({ builderId: p.builderId, installationId: 1, now }, { role, project: p.slug });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as CheckinReply;
};
const send = async (p: Seeded, args: Record<string, unknown>, now: Date = NOW): Promise<ReportReply> => {
  const r = await report({ builderId: p.builderId, installationId: 1, now }, { role: 'chief', project: p.slug, ...args });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
};
const one = async (p: Seeded, event: Record<string, unknown>, now: Date = NOW, role: Role = 'chief') => (await send(p, { role, events: [event] }, now)).events[0];
const yes = (gate: string) => ({ type: 'founder_yes', payload: { gate, quote: 'yes' } });
const row = async (p: Seeded) => (await sql()`SELECT * FROM brain_projects WHERE id = ${p.id}`)[0];
const doneRun = (p: Seeded, role: Role, step: string, when: Date) =>
  sql()`INSERT INTO brain_runs (project_id, role, step_id, status, outcome, started_at, finished_at, created_at) VALUES (${p.id}, ${role}, ${step}, 'done', 'done', ${when}, ${when}, ${when})`;

/** The Chief's intake steps up to and with the classify step, done. */
const classifyDone = async (p: Seeded) => {
  const ids = stepsFor('intake', 'chief').map((s) => s.id);
  for (const id of ids.slice(0, ids.indexOf('intake-chief-classify') + 1)) await doneRun(p, 'chief', id, at(-MIN));
};

test('review 1: a project stopped before it passed intake does not come back at validate', { skip }, async () => {
  const back = { type: 'stage_change', payload: { to: 'validate' } };
  for (const stage of ['intake', 'discover'] as Stage[]) {
    const p = await seed(stage);
    await one(p, yes(`${stage}>killed`));
    await one(p, { type: 'stage_change', payload: { to: 'killed' } });
    await one(p, yes('killed>validate'), at(MIN));
    const r = await one(p, back, at(2 * MIN));
    assert.deepEqual([r.result, r.reason], ['rejected', NEVER_VALIDATED], stage);
    assert.equal((await row(p)).stage, 'killed');
  }
  assert.ok(NEVER_VALIDATED.length <= 120);
  // A project that had passed intake comes back as before.
  const p = await seed('intake');
  for (const [role, id] of [['researcher', 'intake-researcher-demand'], ['cto', 'intake-cto-delivery-paragraph'], ['growth', 'intake-growth-count']] as [Role, string][]) await doneRun(p, role, id, at(-MIN));
  await one(p, yes('intake>validate'));
  assert.equal((await one(p, back)).result, 'stored');
  await one(p, yes('validate>killed'), at(MIN));
  await one(p, { type: 'stage_change', payload: { to: 'killed' } }, at(MIN));
  await one(p, yes('killed>validate'), at(2 * MIN));
  assert.equal((await one(p, back, at(3 * MIN))).result, 'stored');
  assert.equal((await row(p)).stage, 'validate');
});

test('review 2 and 4: with no class the role is told to come back in an hour, and only the Chief classes the idea', { skip }, async () => {
  const p = await seed('intake', {});
  await classifyDone(p);
  const c = await check(p, 'chief');
  assert.deepEqual([c.nothing_due, c.next_due, c.agent_note], [true, at(HOUR).toISOString(), NO_KIND_NOTE]);
  const classed = { type: 'intake_classified', payload: { kind: 'vague' } };
  for (const role of ['researcher', 'cto', 'growth', 'cfo'] as Role[]) {
    const r = await one(p, classed, NOW, role);
    assert.deepEqual([r.result, r.reason], ['rejected', KIND_CHIEF_ONLY], role);
  }
  assert.equal((await row(p)).flags.intake_kind, undefined);
  assert.equal((await one(p, classed)).result, 'stored');
  assert.equal((await row(p)).flags.intake_kind, 'vague');
});

test('review 5: a new class closes the open run of a step that no longer applies', { skip }, async () => {
  const p = await seed('intake', { intake_kind: 'vague' });
  await classifyDone(p);
  const vague = await check(p, 'chief');
  assert.equal(vague.step_id, 'intake-chief-vague');
  await one(p, { type: 'intake_classified', payload: { kind: 'master_plan' } }, at(MIN));
  const [run] = await sql()`SELECT status, outcome, finished_at FROM brain_runs WHERE id = ${vague.run_id!}`;
  assert.deepEqual([run.status, run.outcome, run.finished_at?.toISOString()], ['failed', SUPERSEDED, at(MIN).toISOString()]);
  assert.equal((await check(p, 'chief', at(2 * MIN))).step_id, 'intake-chief-master-plan');
  // A run of a step that still applies stays open.
  const q = await seed('intake', { intake_kind: 'vague' });
  const classify = await check(q, 'chief');
  assert.equal(stepsFor('intake', 'chief').find((s) => s.id === classify.step_id)?.only, undefined);
  await one(q, { type: 'intake_classified', payload: { kind: 'narrow' } }, at(MIN));
  assert.equal((await sql()`SELECT status FROM brain_runs WHERE id = ${classify.run_id!}`)[0].status, 'running');
});

test('review 6: a done report does not reopen a blocked run of an earlier stage entry', { skip }, async () => {
  const p = await seed('validate');
  const c = await check(p, 'chief');
  await send(p, { run_id: c.run_id, outcome: 'blocked' }, at(MIN));
  await sql()`UPDATE brain_projects SET stage_entered_at = ${at(2 * MIN)} WHERE id = ${p.id}`;
  await send(p, { run_id: c.run_id, outcome: 'done' }, at(3 * MIN));
  const [run] = await sql()`SELECT status, outcome FROM brain_runs WHERE id = ${c.run_id!}`;
  assert.deepEqual([run.status, run.outcome], ['failed', 'blocked']);
});

test('review 7: the picked idea is read like the idea of a new project', { skip }, async () => {
  const p = await seed('discover');
  await one(p, yes('discover>intake'));
  const bad = await one(p, { type: 'stage_change', payload: { to: 'intake', idea: `Invoices${String.fromCodePoint(7)} for plumbers` } });
  assert.deepEqual([bad.result, bad.reason], ['rejected', NO_PICKED_IDEA]);
  assert.equal((await one(p, { type: 'stage_change', payload: { to: 'intake', idea: ' Invoices\r\nfor plumbers ' } })).result, 'stored');
  assert.equal((await row(p)).idea_raw, 'Invoices\nfor plumbers');
});
