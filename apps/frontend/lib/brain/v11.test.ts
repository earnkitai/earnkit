/**
 * Brain v1.1, loop fixes: the owner may use EarnKit's own names; intake steps branch on the idea's class; a checkin
 * beside a report never returns a reported run; a step names who does its parts.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import { sql } from '../v5/db';
import { isRefused } from '../v5/tool-input';
import { HELD_NOTE, NO_KIND_NOTE, NO_KIND_REASON, checkin, choose, type CheckinReply } from './checkin';
import { KIND_NEEDED, KIND_ONLY_IN_INTAKE } from './guards';
import { stepsFor, type Role, type Stage } from './playbook';
import { OFFICIAL_NAME_LINE, createProject, intakeKind, isOwnerGithubId, newPaymentTag, ownerGithubIds, slugProblem } from './projects';
import { KIND_MISSING_LINE, openRunNote, report, type ReportReply } from './report';
import { CHECKIN_DESCRIPTION } from './tool-text';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

const NOW = new Date('2026-12-09T12:00:00Z');
const at = (ms: number): Date => new Date(NOW.getTime() + ms);
let n = 0;
const founder = async (): Promise<{ id: number; githubId: number }> => {
  n++;
  const githubId = 910000 + n;
  const [b] = await sql()`INSERT INTO builders (github_id, login) VALUES (${githubId}, ${'brain-v11-' + n}) RETURNING id`;
  return { id: b.id as number, githubId };
};
type Seeded = { builderId: number; id: string; slug: string };
async function seed(stage: Stage, flags: Record<string, unknown> = {}): Promise<Seeded> {
  const b = await founder();
  const slug = `v11-${stage}-${n}`;
  const [p] = await sql()`
    INSERT INTO brain_projects (builder_id, slug, payment_tag, stage, stage_entered_at, idea_raw, flags)
    VALUES (${b.id}, ${slug}, ${newPaymentTag()}, ${stage}, ${at(-3_600_000)}, 'an idea', ${sql().json(flags as never)}) RETURNING id`;
  return { builderId: b.id, id: p.id as string, slug };
}
const check = async (p: Seeded, role: Role, now: Date = NOW): Promise<CheckinReply> => {
  const r = await checkin({ builderId: p.builderId, installationId: 1, now }, { role, project: p.slug });
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as CheckinReply;
};
const send = (p: Seeded, args: Record<string, unknown>, now: Date = NOW) => report({ builderId: p.builderId, installationId: 1, now }, { role: 'chief', project: p.slug, ...args });
const done = async (p: Seeded, args: Record<string, unknown>, now: Date = NOW): Promise<ReportReply> => {
  const r = await send(p, { outcome: 'done', ...args }, now);
  assert.equal(isRefused(r), false, JSON.stringify(r));
  return r as ReportReply;
};
const classified = (kind: string) => ({ type: 'intake_classified', payload: { kind } });
/** The Chief's once steps in intake as checkin serves them, each reported done; `kind` is reported at the classify step. */
async function walk(p: Seeded, kind: string | null): Promise<string[]> {
  const served: string[] = [];
  for (let i = 0; i < 20; i++) {
    const c = await check(p, 'chief', at(i * 1000));
    if (c.nothing_due) break;
    served.push(c.step_id!);
    await done(p, { run_id: c.run_id, ...(kind && c.step_id === 'intake-chief-classify' ? { events: [classified(kind)] } : {}) }, at(i * 1000));
  }
  return served;
}
const chiefIds = (keep: (only: readonly string[] | undefined) => boolean): string[] => stepsFor('intake', 'chief').filter((s) => keep(s.only)).map((s) => s.id);

// ---- 1. the owner's own brand name ----

test('v1.1: the owner ids come from EARNKIT_OWNER_GITHUB_IDS, numbers only', () => {
  assert.deepEqual(ownerGithubIds({}), []);
  assert.deepEqual(ownerGithubIds({ EARNKIT_OWNER_GITHUB_IDS: ' 12, jenil, 034, 99 ,' }), ['12', '99']);
  const env = { EARNKIT_OWNER_GITHUB_IDS: '12,99' };
  assert.deepEqual([isOwnerGithubId(12, env), isOwnerGithubId('99', env), isOwnerGithubId(13, env), isOwnerGithubId(null, env), isOwnerGithubId(12, {})], [true, true, false, false, false]);
  // The brain list is not the owner list.
  assert.equal(isOwnerGithubId(12, { EARNKIT_BRAIN_GITHUB_IDS: '12' }), false);
});

test("v1.1: EarnKit's own names pass the slug rule for an owner only; every other rule stays for the owner", () => {
  for (const s of ['earnkit', 'earnkit-dogfood', 'my-earnkit', 'tokenfi', 'tokenfi-labs', 'earnk1t']) {
    assert.equal(slugProblem(s), 'reserved', s);
    assert.equal(slugProblem(s, { owner: true }), null, s);
  }
  for (const s of ['stripe', 'earnkit-stripe', 'earnkit-login', 'earnkit-support', 'paypal-earnkit', 'www', 'api-earnkit', 'admin', 'brain', 'mcp'])
    assert.equal(slugProblem(s, { owner: true }), 'reserved', s);
  for (const s of ['ea', 'ab--earnkit', '-earnkit']) assert.equal(slugProblem(s, { owner: true }), 'malformed', s);
  assert.match(OFFICIAL_NAME_LINE, /Pick another name\.$/);
  assert.ok(!OFFICIAL_NAME_LINE.includes('\n') && OFFICIAL_NAME_LINE.length <= 80);
});

test('v1.1: an owner account starts a project named earnkit; anyone else is told to pick another name', { skip }, async () => {
  const owner = await founder();
  const other = await founder();
  const before = process.env.EARNKIT_OWNER_GITHUB_IDS;
  process.env.EARNKIT_OWNER_GITHUB_IDS = String(owner.githubId);
  try {
    const made = await createProject(owner.id, { idea: 'EarnKit itself', name: 'EarnKit' });
    assert.deepEqual([made.ok, made.ok && made.project.slug], [true, 'earnkit']);
    // The slug is taken now: the owner's second one gets a suffix, which also passes for the owner.
    const second = await createProject(owner.id, { idea: 'another', name: 'earnkit' });
    assert.deepEqual([second.ok, second.ok && second.project.slug], [true, 'earnkit-2']);
    const dog = await checkin({ builderId: owner.id, installationId: 1, now: NOW }, { role: 'chief', idea: 'dogfood', name: 'earnkit-dogfood', new_project: true });
    assert.equal((dog as CheckinReply).project?.slug, 'earnkit-dogfood', JSON.stringify(dog));
    assert.deepEqual(await createProject(owner.id, { idea: 'x', name: 'Stripe Pay' }), { ok: false, reason: 'bad_name', problem: 'reserved' });
    assert.deepEqual(await createProject(other.id, { idea: 'x', name: 'earnkit-dogfood' }), { ok: false, reason: 'bad_name', problem: 'reserved' });
    const refused = await checkin({ builderId: other.id, installationId: 1, now: NOW }, { role: 'chief', idea: 'x', name: 'earnkit' });
    assert.equal(isRefused(refused), true);
    assert.equal((refused as { show_to_builder: string }).show_to_builder, OFFICIAL_NAME_LINE);
    // With the list unset nobody is an owner.
    delete process.env.EARNKIT_OWNER_GITHUB_IDS;
    assert.deepEqual(await createProject(owner.id, { idea: 'x', name: 'earnkit-three' }), { ok: false, reason: 'bad_name', problem: 'reserved' });
  } finally {
    if (before === undefined) delete process.env.EARNKIT_OWNER_GITHUB_IDS;
    else process.env.EARNKIT_OWNER_GITHUB_IDS = before;
    await sql()`DELETE FROM brain_events WHERE project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${owner.id})`;
    await sql()`DELETE FROM brain_runs WHERE project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${owner.id})`;
    await sql()`DELETE FROM brain_projects WHERE builder_id = ${owner.id}`;
  }
});

// ---- 2. steps branch on the class ----

test('v1.1: a master plan is never served the vague step, a vague idea never the master plan step, a narrow idea neither', { skip }, async () => {
  const all = chiefIds(() => true);
  assert.ok(all.includes('intake-chief-vague') && all.includes('intake-chief-master-plan'));
  for (const kind of ['master_plan', 'vague', 'narrow']) {
    const p = await seed('intake');
    const served = await walk(p, kind);
    assert.deepEqual(served, chiefIds((only) => !only || only.includes(kind)), kind);
    const [row] = await sql()`SELECT flags FROM brain_projects WHERE id = ${p.id}`;
    assert.equal(intakeKind({ flags: row.flags }), kind);
    assert.equal((await check(p, 'chief', at(60_000))).project.kind, kind);
  }
});

test('v1.1: the classify step cannot end done without the class, and the report that tries writes nothing', { skip }, async () => {
  const p = await seed('intake');
  let c = await check(p, 'chief');
  while (c.step_id !== 'intake-chief-classify') {
    await done(p, { run_id: c.run_id });
    c = await check(p, 'chief');
  }
  const eventsBefore = (await sql()`SELECT count(*)::int AS c FROM brain_events WHERE project_id = ${p.id}`)[0].c;
  for (const events of [undefined, [{ type: 'note', payload: { text: 'it is a master plan' } }], [classified('huge')]]) {
    const r = await send(p, { outcome: 'done', run_id: c.run_id, report_key: 'classify-1', ...(events ? { events } : {}) });
    assert.equal(isRefused(r), true, JSON.stringify(r));
    assert.equal((r as { show_to_builder: string }).show_to_builder, KIND_MISSING_LINE);
    assert.match((r as { agent_note: string }).agent_note, /intake_classified.*master_plan, vague or narrow/);
  }
  const [run] = await sql()`SELECT status, outcome FROM brain_runs WHERE id = ${c.run_id}`;
  assert.deepEqual([run.status, run.outcome], ['running', null]);
  assert.equal((await sql()`SELECT count(*)::int AS c FROM brain_events WHERE project_id = ${p.id}`)[0].c, eventsBefore);
  // A wrong kind is rejected by name; the class may come in a progress report first, then the step ends.
  const progress = (await send(p, { run_id: c.run_id, events: [classified('huge'), classified('master_plan')] })) as ReportReply;
  assert.deepEqual(progress.events.map((e) => [e.result, e.reason]), [['rejected', KIND_NEEDED], ['stored', undefined]]);
  const closed = await done(p, { run_id: c.run_id, report_key: 'classify-1' });
  assert.deepEqual([closed.outcome, closed.more_now], ['done', true]);
  assert.equal((await check(p, 'chief')).step_id, 'intake-chief-master-plan');
  // blocked and failed end the step without a class: nothing is picked after them.
  const untrusted = (await send(p, { events: [{ ...classified('vague'), source: 'untrusted' }] })) as ReportReply;
  assert.equal(untrusted.events[0].result, 'rejected');
});

test('v1.1: a project whose classify step was done before v1.1 is asked for its class, then goes on', { skip }, async () => {
  const p = await seed('intake');
  // As v1 left it: every step up to and with the master plan step done, no class on the project.
  for (const id of chiefIds(() => true).slice(0, chiefIds(() => true).indexOf('intake-chief-master-plan') + 1))
    await sql()`INSERT INTO brain_runs (project_id, role, step_id, status, outcome, started_at, finished_at, created_at) VALUES (${p.id}, 'chief', ${id}, 'done', 'done', ${NOW}, ${NOW}, ${NOW})`;
  const c = await check(p, 'chief', at(1000));
  assert.deepEqual([c.nothing_due, c.reason, c.agent_note, c.next_due, c.run_id], [true, NO_KIND_REASON, NO_KIND_NOTE, at(1000 + 3_600_000).toISOString(), null]);
  const r = (await send(p, { events: [classified('master_plan')] }, at(2000))) as ReportReply;
  assert.equal(r.events[0].result, 'stored');
  assert.equal((await check(p, 'chief', at(3000))).step_id, 'intake-chief-checks');
  // Only in intake.
  const v = await seed('validate');
  assert.deepEqual(((await send(v, { events: [classified('narrow')] })) as ReportReply).events.map((e) => e.reason), [KIND_ONLY_IN_INTAKE]);
});

// ---- 3. checkin beside report ----

const RUN = { id: '1', step_id: 'a', step_ids: null, status: 'running', outcome: null, started_at: NOW, finished_at: null, created_at: NOW };
const STEPS = [
  { id: 'a', cadence: 'once' as const, text: 'A', file: 'x.md' },
  { id: 'b', cadence: 'once' as const, text: 'B', file: 'x.md' },
];

test('v1.1: a report closes a run in one update, so no run is ever running with an outcome; an open run is held', { skip }, async () => {
  const entered = at(-3_600_000);
  assert.equal(choose(STEPS, [RUN], entered, at(1000), false).kind, 'held');
  // Every outcome, and a report sent twice: status, outcome and finished_at change together.
  for (const outcome of ['done', 'failed', 'blocked']) {
    const p = await seed('validate');
    const c = await check(p, 'chief');
    await Promise.all([send(p, { run_id: c.run_id, outcome }, at(1000)), send(p, { run_id: c.run_id, outcome }, at(1000))]);
    assert.notEqual((await check(p, 'chief', at(2000))).run_id, c.run_id, outcome);
  }
  const [torn] = await sql()`SELECT count(*)::int AS c FROM brain_runs WHERE status = 'running' AND (outcome IS NOT NULL OR finished_at IS NOT NULL)`;
  assert.equal(torn.c, 0);
  // A step that applies to some classes only stops the choice while the class is unknown.
  const branch = [{ ...STEPS[0], only: ['vague' as const] }, STEPS[1]];
  assert.deepEqual(choose(branch, [], entered, NOW, false, true), { kind: 'nothing', reason: NO_KIND_REASON, blocked: [] });
  assert.equal(choose(branch, [], entered, NOW, false, false).kind, 'serve');
});

/** Backends of this database waiting on a lock that `pid` holds, or behind one that does. */
async function waiting(tx: postgres.TransactionSql, pid: number): Promise<number> {
  const rows = await tx<{ pid: number; bl: number[] }[]>`SELECT pid, pg_blocking_pids(pid) AS bl FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  const direct = rows.filter((r) => r.bl.includes(pid)).map((r) => r.pid);
  return rows.filter((r) => r.bl.includes(pid) || r.bl.some((b) => direct.includes(b))).length;
}
/**
 * Starts `first`, then `second`, each only once the one before is waiting on the founder's row. A connection of its
 * own holds that row until both wait, so the order they reach the lock in is fixed.
 */
async function inOrder<A, B>(builderId: number, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> {
  const blocker = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  // Both callers need a pool connection of their own: open three before the row is held.
  await Promise.all([1, 2, 3].map(() => sql()`SELECT pg_sleep(0.05)`));
  let a!: Promise<A>;
  let b!: Promise<B>;
  try {
    await blocker.begin(async (tx) => {
      await tx`SELECT id FROM builders WHERE id = ${builderId} FOR UPDATE`;
      const [{ pid }] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      const until = async (count: number) => {
        for (let i = 0; i < 500; i++) {
          if ((await waiting(tx, pid)) >= count) return;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error(`never saw ${count} waiting: ${JSON.stringify(await tx`SELECT pid, state, wait_event_type, pg_blocking_pids(pid) AS bl, left(query, 40) AS q FROM pg_stat_activity WHERE datname = current_database()`)}`);
      };
      a = first();
      await until(1);
      b = second();
      await until(2);
    });
  } finally {
    await blocker.end();
  }
  return [await a, await b];
}

test('v1.1: a checkin that arrives while a report is in flight gets the next step, never the run just reported', { skip }, async () => {
  const p = await seed('intake', { intake_kind: 'narrow' });
  const first = await check(p, 'chief');
  assert.equal(first.step_id, 'intake-chief-setup-tell');
  const ctx = (ms: number) => ({ builderId: p.builderId, installationId: 1, now: at(ms) });
  // The report reaches the lock first, the checkin second: the checkin sees the run closed.
  const [r, c] = await inOrder(
    p.builderId,
    () => report(ctx(1000), { role: 'chief', project: p.slug, run_id: first.run_id, outcome: 'done' }),
    () => checkin(ctx(2000), { role: 'chief', project: p.slug }),
  );
  assert.equal((r as ReportReply).outcome, 'done');
  const next = c as CheckinReply;
  assert.deepEqual([next.step_id, next.already_running, next.run_id !== first.run_id], ['intake-chief-setup-ask', false, true]);
  // The other order: the checkin is answered first, with the run still open, and says so in one line.
  const [held, closed] = await inOrder(
    p.builderId,
    () => checkin(ctx(3000), { role: 'chief', project: p.slug }),
    () => report(ctx(4000), { role: 'chief', project: p.slug, run_id: next.run_id, outcome: 'done' }),
  );
  const h = held as CheckinReply;
  assert.deepEqual([h.run_id, h.already_running, h.agent_note], [next.run_id, true, HELD_NOTE]);
  assert.equal((closed as ReportReply).outcome, 'done');
  // Once the report has returned, no checkin returns a run that has an outcome.
  const after_ = await check(p, 'chief', at(5000));
  assert.deepEqual([after_.step_id, after_.already_running], ['intake-chief-setup-find', false]);
  const [row] = await sql()`SELECT outcome FROM brain_runs WHERE id = ${after_.run_id}`;
  assert.equal(row.outcome, null);
  for (let i = 0; i < 5; i++) {
    const [rr, cc] = await Promise.all([
      report(ctx(6000 + i * 10), { role: 'chief', project: p.slug, run_id: (await check(p, 'chief', at(5500 + i * 10))).run_id, outcome: 'done' }),
      checkin(ctx(6001 + i * 10), { role: 'chief', project: p.slug }),
    ]);
    assert.equal(isRefused(rr), false, JSON.stringify(rr));
    const reply = cc as CheckinReply;
    if (reply.run_id === null) continue;
    const [open] = await sql()`SELECT outcome, status FROM brain_runs WHERE id = ${reply.run_id}`;
    // Either order is consistent: a held run was open when it was returned, and a fresh one is open now.
    if (!reply.already_running) assert.deepEqual([open.outcome, open.status], [null, 'running']);
  }
  assert.match(CHECKIN_DESCRIPTION, /Wait for report to return before you call checkin again/);
});

test('v1.1: a report with an outcome that names no run says which run is still open', { skip }, async () => {
  const p = await seed('intake');
  const c = await check(p, 'chief');
  const r = await done(p, { note: 'did the first step' });
  assert.deepEqual([r.run_id, r.agent_note], [null, openRunNote(c.run_id!)]);
  assert.equal((await done(p, { run_id: c.run_id })).agent_note, 'More is waiting. Check in again now.');
  // A report of events only, outside a step, gets no such line.
  await check(p, 'chief');
  assert.equal(((await send(p, { events: [{ type: 'note', payload: {} }] })) as ReportReply).agent_note, undefined);
});

// ---- 4. who does a step ----

test('v1.1: the checks step names its roles in its own text, and the reply carries no field for it', { skip }, async () => {
  const p = await seed('intake', { intake_kind: 'narrow' });
  for (const id of chiefIds((only) => !only)) {
    if (id === 'intake-chief-checks') break;
    await sql()`INSERT INTO brain_runs (project_id, role, step_id, status, outcome, started_at, finished_at, created_at) VALUES (${p.id}, 'chief', ${id}, 'done', 'done', ${NOW}, ${NOW}, ${NOW})`;
  }
  const c = await check(p, 'chief', at(1000));
  assert.equal(c.step_id, 'intake-chief-checks');
  assert.match(c.instruction ?? '', /Hand checks 1, 3 and 4 to their roles and wait for their answers\. Do not search X yourself\./);
  assert.equal('who' in c, false);
  const growth = await check(p, 'growth', at(1000));
  assert.equal(growth.step_id, 'intake-growth-count');
  // The Growth step no longer pulls in the sell file: its reply is small.
  assert.ok(JSON.stringify(growth).length < 3500, String(JSON.stringify(growth).length));
});
