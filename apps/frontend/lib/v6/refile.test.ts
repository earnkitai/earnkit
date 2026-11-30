/**
 * v3.8 G-B I B: re-filing an application under another project moves it, never inserts a second row. G-B rerun (Nov 30):
 * passing a project created new rows, so Fe, Delphi, Ship or Die and soonami each sat under two projects. Seeded the way
 * production has them: two rows of one program, one per project key.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { sql } from '../v5/db';
import { flagOn, withFlagPreview } from '../v5/flags';
import { mcpCall } from '../v5/fixtures/mcp-call';
import { programFixture } from '../v5/fixtures/program';
import { upsertProgram } from '../v5/programs';
import { connectInstallation, saveInstallation } from '../v5/installations';
import { linkInstallation, upsertBuilder } from './builders';
import { mergeNote, stronger } from './refile';

after(() => sql().end());

const NOW = new Date('2026-11-30T05:30:00Z');
const IMPORT = new Date('2026-11-30T00:52:00Z');
const SENT = new Date('2026-11-16T12:00:00Z');
let gh = 988_000;

async function signedIn() {
  const token = `refile-${process.pid}-${Math.random()}`;
  await saveInstallation(token, 'Jenil AI');
  const id = (await connectInstallation(token))!.id;
  const b = await upsertBuilder({ github_id: ++gh, login: `refile${gh}`, name: null, avatar_url: null }, NOW);
  await linkInstallation(id, b.id, NOW);
  return { id, b, owner: `b:${b.id}` };
}
type Seed = { key: string; status: string; stage?: string; sent_at?: Date | null; proof?: Record<string, string> | null; at?: Date; app?: string; draft?: Record<string, string>; note?: string };
async function seed(owner: string, inst: number, program: string, rows: Seed[]) {
  for (const r of rows) {
    await sql()`INSERT INTO applications (owner, installation_id, program_id, status, stage, at, sent_at, project_id, identity, proof, application_id, draft_text, note)
      VALUES (${owner}, ${inst}, ${program}, ${r.status}, ${r.stage ?? null}, ${r.at ?? IMPORT}, ${r.sent_at ?? null}, ${r.key}, ${r.key}, ${r.proof ? sql().json(r.proof) : null},
        ${r.app ?? null}, ${r.draft ? sql().json(r.draft) : null}, ${r.note ?? null})`;
    await sql()`INSERT INTO application_history (owner, installation_id, program_id, status, at, source, project_id) VALUES (${owner}, ${inst}, ${program}, ${r.status}, ${r.at ?? IMPORT}, 'builder', ${r.key})`;
  }
}
const rows = (owner: string, program: string) => sql()<{ project_id: string; status: string; stage: string | null; sent_at: Date | null; proof: Record<string, string> | null; application_id: string | null; draft_text: unknown; note: string | null }[]>`
  SELECT project_id, status, stage, sent_at, proof, application_id, draft_text, note FROM applications WHERE owner = ${owner} AND program_id = ${program} ORDER BY project_id`;
const history = (owner: string, program: string) => sql()<{ project_id: string; status: string; note: string | null }[]>`
  SELECT project_id, status, note FROM application_history WHERE owner = ${owner} AND program_id = ${program} ORDER BY id`;
const refile = (ctx: { installationId: number; builderId: number | null }, args: Record<string, unknown>) =>
  withFlagPreview(true, () => mcpCall({ ...ctx, now: NOW }, 'track', { action: 'refile', ...args }));

test('a row under the wrong project MOVES: its key changes, state, sent_at, proof and history kept, no second row', async () => {
  const s = await signedIn();
  const p = `gbi-b-ship-${s.b.id}`;
  await upsertProgram(programFixture({ id: p, title: 'Ship or Die' }), 'file', NOW);
  await seed(s.owner, s.id, p, [{ key: 'name:onchainkit', status: 'applied', sent_at: SENT, proof: { confirmation: 'Entered Nov 16' }, app: `app-${p}` }]);
  const r = await refile({ installationId: s.id, builderId: s.b.id }, { program_id: p, project: { name: 'Pip & Crew' } });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.reply!.show_to_builder, 'Moved Ship or Die to "Pip & Crew".');
  const [only, ...none] = await rows(s.owner, p);
  assert.deepEqual(none, []);
  assert.deepEqual([only.project_id, only.status, only.sent_at?.toISOString(), only.proof, only.application_id], ['name:pip & crew', 'applied', SENT.toISOString(), { confirmation: 'Entered Nov 16' }, `app-${p}`]);
  const h = await history(s.owner, p);
  assert.deepEqual(h.map((x) => [x.project_id, x.status]), [['name:pip & crew', 'applied'], ['name:pip & crew', 'refiled']]);
  assert.match(h[1].note!, /^Re-filed from name:onchainkit\. State: applied\.$/);
  // Again: already there, nothing to move, nothing written.
  const again = await refile({ installationId: s.id, builderId: s.b.id }, { program_id: p, project: { name: 'Pip & Crew' } });
  assert.match(String(again.reply!.agent_note), /already filed under name:pip & crew only/);
  assert.equal((await history(s.owner, p)).length, 2);
});

test('soonami, as production holds it: two interview rows MERGE into the named project with the 16 Nov send and the stored draft', async () => {
  const s = await signedIn();
  const p = `gbi-b-soonami-${s.b.id}`;
  await upsertProgram(programFixture({ id: p, title: 'soonami Venturethon 11' }), 'file', NOW);
  await seed(s.owner, s.id, p, [
    { key: 'name:onchainkit', status: 'applied', stage: 'interview', sent_at: IMPORT, at: IMPORT, proof: { confirmation: 'Accepted into the cohort' }, app: `old-${p}`, note: 'first run' },
    { key: 'name:earnkit', status: 'applied', stage: 'interview', sent_at: SENT, at: new Date(NOW.getTime() - 3_600_000), draft: { pitch: 'EarnKit ...' } },
  ]);
  const r = await refile({ installationId: s.id, builderId: s.b.id }, { program_id: p, project: { name: 'EarnKit' } });
  assert.equal(r.isError, false, r.text);
  assert.equal(r.reply!.show_to_builder, 'Moved soonami Venturethon 11 to "EarnKit"; it is one application there now.');
  const got = await rows(s.owner, p);
  assert.equal(got.length, 1);
  const [m] = got;
  assert.deepEqual([m.project_id, m.status, m.stage, m.sent_at?.toISOString()], ['name:earnkit', 'applied', 'interview', SENT.toISOString()]);
  assert.deepEqual(m.proof, { confirmation: 'Accepted into the cohort' });
  assert.deepEqual(m.draft_text, { pitch: 'EarnKit ...' });
  // The kept row had no application id: the other's is carried, never lost.
  assert.equal(m.application_id, `old-${p}`);
  const h = await history(s.owner, p);
  assert.deepEqual(h.map((x) => x.project_id), ['name:earnkit', 'name:earnkit', 'name:earnkit']);
  assert.match(h[2].note!, /^Merged from name:onchainkit; the other row was interview\. Its note: first run State: applied\.$/);
});

test('merge keeps the stronger state (B15): a rejection under the old project beats an applied one under the new', async () => {
  const s = await signedIn();
  const p = `gbi-b-rank-${s.b.id}`;
  await upsertProgram(programFixture({ id: p, title: 'Rank Grant' }), 'file', NOW);
  await seed(s.owner, s.id, p, [
    { key: 'name:old', status: 'rejected', sent_at: SENT, proof: { url: 'https://example.org/entry/1' }, at: IMPORT },
    { key: 'name:new', status: 'applied', sent_at: IMPORT, proof: { url: 'https://example.org/entry/2', confirmation: 'ref 7' }, at: NOW },
  ]);
  const r = await refile({ installationId: s.id, builderId: s.b.id }, { program_id: p, project: { name: 'New' } });
  assert.equal(r.isError, false, r.text);
  const [m] = await rows(s.owner, p);
  assert.deepEqual([m.project_id, m.status, m.sent_at?.toISOString()], ['name:new', 'rejected', SENT.toISOString()]);
  // Both proofs' fields; the stronger row's url on a clash, the other url named in the history row.
  assert.deepEqual(m.proof, { url: 'https://example.org/entry/1', confirmation: 'ref 7' });
  const last = (await history(s.owner, p)).at(-1)!;
  assert.match(last.note!, /Its proof: url https:\/\/example\.org\/entry\/2\./);
});

test('a program that left the catalog (Fe) re-files by its id; several other projects need from_project', async () => {
  const s = await signedIn();
  const p = `gbi-b-gone-${s.b.id}`;
  await seed(s.owner, s.id, p, [{ key: 'name:a', status: 'skipped' }, { key: 'name:b', status: 'skipped' }]);
  const many = await refile({ installationId: s.id, builderId: s.b.id }, { program_id: p, project: { name: 'EarnKit' } });
  assert.equal(many.isError, true);
  assert.match(many.text, /tracked under name:a, name:b; pass from_project/);
  const one = await refile({ installationId: s.id, builderId: s.b.id }, { program_id: p, project: { name: 'EarnKit' }, from_project: 'name:a' });
  assert.equal(one.isError, false, one.text);
  assert.deepEqual((await rows(s.owner, p)).map((r) => r.project_id), ['name:b', 'name:earnkit']);
});

test('onto a repo key only with the tie: signed out, sign-in first and nothing moves', async () => {
  const token = `refile-out-${Math.random()}`;
  await saveInstallation(token, 'Agent');
  const id = (await connectInstallation(token))!.id;
  const p = `gbi-b-repo-${id}`;
  await upsertProgram(programFixture({ id: p, title: 'Repo Grant' }), 'file', NOW);
  await seed(`i:${id}`, id, p, [{ key: 'https://github.com/coinbase/onchainkit', status: 'skipped' }]);
  const r = await refile({ installationId: id, builderId: null }, { program_id: p, project: { name: 'EarnKit', repo_url: 'https://github.com/earnkitai/earnkit' } });
  assert.equal(r.isError, true);
  assert.equal(r.reply!.show_to_builder, 'Sign in first so I can check the repo is yours.');
  assert.deepEqual((await rows(`i:${id}`, p)).map((x) => x.project_id), ['https://github.com/coinbase/onchainkit']);
});

test('a track with a project while another project holds the program points the agent at refile; off, refile is unknown', async () => {
  const s = await signedIn();
  const p = `gbi-b-hint-${s.b.id}`;
  await upsertProgram(programFixture({ id: p, title: 'Hint Grant' }), 'file', NOW);
  await seed(s.owner, s.id, p, [{ key: 'name:onchainkit', status: 'skipped' }]);
  const r = await withFlagPreview(true, () => mcpCall({ installationId: s.id, builderId: s.b.id, now: NOW }, 'track', { program_id: p, status: 'skipped', project: { name: 'EarnKit' } }));
  assert.match(String(r.reply!.agent_note), /call track with action refile/);
  // Off (EARNKIT_FLAGS without track_v2, no preview): refile is an unknown key, nothing moves.
  if (!flagOn('track_v2')) {
    const off = await withFlagPreview(false, () => mcpCall({ installationId: s.id, builderId: s.b.id, now: NOW }, 'track', { action: 'refile', program_id: p, project: { name: 'EarnKit' } }));
    assert.equal(off.isError, true);
  }
  assert.equal((await rows(s.owner, p)).length, 2);
});

test('stronger and mergeNote (pure)', () => {
  const at = (ms: number) => new Date(ms);
  assert.equal(stronger({ status: 'won', stage: null, at: at(1) }, { status: 'applied', stage: 'interview', at: at(2) }), true);
  assert.equal(stronger({ status: 'applied', stage: 'interview', at: at(1) }, { status: 'applied', stage: null, at: at(2) }), true);
  assert.equal(stronger({ status: 'skipped', stage: null, at: at(3) }, { status: 'started', stage: null, at: at(2) }), true);
  assert.equal(stronger({ status: 'skipped', stage: null, at: at(2) }, { status: 'started', stage: null, at: at(2) }), false);
  assert.equal(mergeNote('', { status: 'applied', stage: null, note: null, proof: null, draft_text: { a: 1 } }, { status: 'skipped', stage: null, note: null, proof: null, draft_text: { b: 1 } }),
    "Merged from no project; the other row was skipped. Its checked draft was replaced by the kept row's.");
});
