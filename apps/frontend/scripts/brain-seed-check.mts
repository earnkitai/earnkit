/**
 * pnpm brain:seed-check: a seeded check of the brain against a test database (brain v1 D1). It makes two throwaway
 * builders and projects (one with an idea, at intake; one with "none", at discover), calls the real `checkin` for the
 * Chief on the first and the Researcher on the second (only the Chief's checkin starts a project, so the second is
 * made with `createProject`, the function that checkin itself uses), prints what each was served, and checks it is the first step
 * the playbook loader gives for that stage and role. Then it walks the intake Chief through its once steps with
 * checkin and report, to show `more_now`. It deletes everything it made (children first) and exits 1 on any mismatch.
 *
 * It refuses to run unless the database named in DATABASE_URL ends in `_test`. It prints the database's name only,
 * never the URL.
 */
import './env.mts';
import { randomBytes } from 'node:crypto';

/** The database a connection URL names, or null. Never the rest of the URL. Pure. */
function databaseName(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
    return name === '' ? null : name;
  } catch {
    return null;
  }
}

const database = databaseName(process.env.DATABASE_URL);
if (database === null || !database.endsWith('_test')) {
  console.error(database === null ? 'brain seed check: DATABASE_URL names no database; nothing was run.' : `brain seed check: the database "${database}" is not a test database (its name must end in _test); nothing was run.`);
  process.exit(1);
}
console.log(`database: ${database}`);

const { sql } = await import('../lib/v5/db');
const { checkin } = await import('../lib/brain/checkin');
const { report } = await import('../lib/brain/report');
const { createProject } = await import('../lib/brain/projects');
const { stepsFor } = await import('../lib/brain/playbook');
type CheckinReply = import('../lib/brain/checkin').CheckinReply;
type Role = import('../lib/brain/playbook').Role;

const db = sql();
const LOGIN = 'brain-seed-check-';
const problems: string[] = [];
/** Records a mismatch and keeps going, so one run shows every one. */
function expect(ok: boolean, what: string): void {
  if (!ok) problems.push(what);
}

/** Everything this script made, now or in a run that died: events and money, runs, projects, then the builders. */
async function cleanUp(): Promise<number> {
  const builders = db`SELECT id FROM builders WHERE login LIKE ${LOGIN + '%'}`;
  const projects = db`SELECT id FROM brain_projects WHERE builder_id IN (${builders})`;
  await db`DELETE FROM brain_money WHERE project_id IN (${projects})`;
  await db`DELETE FROM brain_events WHERE project_id IN (${projects})`;
  await db`DELETE FROM brain_runs WHERE project_id IN (${projects})`;
  await db`DELETE FROM brain_projects WHERE builder_id IN (${builders})`;
  const gone = await db`DELETE FROM builders WHERE login LIKE ${LOGIN + '%'} RETURNING id`;
  return gone.length;
}

/** A throwaway builder: a GitHub id no real account has, and a login only this script uses. */
async function builder(): Promise<number> {
  const tag = randomBytes(6).toString('hex');
  const [b] = await db`INSERT INTO builders (github_id, login) VALUES (${String(8_000_000_000_000 + parseInt(tag, 16))}, ${LOGIN + tag}) RETURNING id`;
  return Number(b.id);
}

const now = new Date();
/** The real checkin, as the MCP tool calls it. A refusal is a mismatch. */
async function check(builderId: number, args: Record<string, unknown>, at: Date = now): Promise<CheckinReply | null> {
  const r = await checkin({ builderId, installationId: 0, now: at }, args, db);
  if (!('step_id' in r) || !('run_id' in r)) {
    expect(false, `checkin ${JSON.stringify(args)} was refused: ${JSON.stringify(r).slice(0, 200)}`);
    return null;
  }
  return r as CheckinReply;
}

/** Prints what a checkin served and checks it against the playbook loader's first step. */
function show(label: string, r: CheckinReply, stage: string, role: Role): void {
  const first = stepsFor(stage, role)[0];
  console.log(`${label}: project ${r.project.slug}, stage ${r.project.stage}, step ${r.step_id}`);
  console.log(`  instruction: ${(r.instruction ?? '').replace(/\s+/g, ' ').slice(0, 80)}`);
  expect(r.project.stage === stage, `${label}: stage is ${r.project.stage}, expected ${stage}`);
  expect(first !== undefined && r.step_id === first.id, `${label}: step is ${r.step_id}, the playbook's first ${stage} ${role} step is ${first?.id}`);
  expect(first !== undefined && (r.instruction ?? '').includes(first.text.trim().slice(0, 40)), `${label}: the instruction does not carry the first step's text`);
}

let failed = false;
try {
  const stale = await cleanUp();
  if (stale > 0) console.log(`removed ${stale} builder(s) an earlier run left`);

  const withIdea = await builder();
  const withNone = await builder();
  const chief = await check(withIdea, { role: 'chief', idea: 'A weekly report of the mistakes in a small shop\'s books.' });
  expect(chief?.created === true, 'intake chief: the project was not made by this checkin');
  const made = await createProject(withNone, { idea: 'none' }, db, now);
  expect(made.ok, 'the project with idea "none" was not made');
  const researcher = made.ok ? await check(withNone, { role: 'researcher', project: made.project.slug }) : null;
  if (chief) show('intake chief', chief, 'intake', 'chief');
  if (researcher) show('discover researcher', researcher, 'discover', 'researcher');
  expect(stepsFor('intake', 'chief')[0]?.id === 'intake-chief-setup-tell', 'the first intake Chief step is not intake-chief-setup-tell');
  expect(stepsFor('discover', 'researcher')[0]?.id === 'discover-researcher-collect', 'the first discover Researcher step is not discover-researcher-collect');

  // One sitting: the intake Chief's once steps, each checkin made because the last answer said more waits.
  if (chief) {
    const once = stepsFor('intake', 'chief').filter((s) => s.cadence === 'once').map((s) => s.id);
    console.log(`walk: intake chief, ${once.length} once steps`);
    const served: string[] = [];
    let current: CheckinReply | null = chief;
    for (let i = 0; current && i < once.length + 2; i++) {
      const at = new Date(now.getTime() + i * 1000);
      if (current.step_id === null || current.run_id === null) break;
      served.push(current.step_id);
      const last = served.length === once.length;
      const r = await report({ builderId: withIdea, installationId: 0, now: at }, { role: 'chief', project: current.project.slug, run_id: current.run_id, outcome: 'done' }, db);
      const more = 'more_now' in r && r.more_now === true;
      console.log(`  ${String(served.length).padStart(2)}. ${current.step_id}: checkin more_now ${current.more_now === true}, report more_now ${more}`);
      expect('outcome' in r && r.outcome === 'done', `report for ${current.step_id} was not recorded: ${JSON.stringify(r).slice(0, 200)}`);
      expect((current.more_now === true) === !last, `checkin for ${current.step_id}: more_now is ${current.more_now === true}, expected ${!last}`);
      expect(more === !last, `report for ${current.step_id}: more_now is ${more}, expected ${!last}`);
      if (!more) break;
      current = await check(withIdea, { role: 'chief', project: current.project.slug }, at);
    }
    expect(JSON.stringify(served) === JSON.stringify(once), `the walk served ${served.join(', ')}; the playbook's once steps are ${once.join(', ')}`);
  }
} catch (e) {
  failed = true;
  console.error(`brain seed check: it threw: ${e instanceof Error ? e.message : 'unknown error'}`);
} finally {
  try {
    const removed = await cleanUp();
    const [left] = await db`SELECT count(*)::int AS n FROM builders WHERE login LIKE ${LOGIN + '%'}`;
    console.log(`cleaned up: ${removed} builders and their projects, runs and events; ${left.n} left`);
    expect(removed === 2 && left.n === 0, `clean-up removed ${removed} builders and left ${left.n}; expected 2 and 0`);
  } catch (e) {
    failed = true;
    console.error(`brain seed check: clean-up threw: ${e instanceof Error ? e.message : 'unknown error'}`);
  }
  await db.end();
}

for (const p of problems) console.error(`MISMATCH: ${p}`);
if (failed || problems.length > 0) {
  console.error(`brain seed check: FAILED (${problems.length} mismatch${problems.length === 1 ? '' : 'es'})`);
  process.exit(1);
}
console.log('brain seed check: ok');
