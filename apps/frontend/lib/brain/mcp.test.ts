/**
 * Brain v2.0 task 1: the MCP server at /mcp serves the four grant tools to every caller, `brain` on or off.
 * Everything a caller can see is what it was at 067a2cec (the tool list, the instructions, llms.txt, the unknown-tool
 * and old-tool answers), pinned against fixtures/tools-067a2cec.json, which was captured by running that commit's own
 * code. The brain tools get their own address (tasks 14 and 15). Every test sets the flags itself,
 * so the file passes under `pnpm test` (all off) and `pnpm test:flags-on` (all on).
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from '../v5/db';
import { windowStart } from '../v5/rate-limit';
import { mcpCall, mcpInstructions, mcpListTools } from '../v5/fixtures/mcp-call';
import { FLAGS, PREVIEW_FLAGS, flagOn, withBrainCaller, withFlagPreview } from '../v5/flags';
import { LLMS_TEXT, llmsText } from '../v5/llms';
import { answerOldTools } from '../v5/old-tools';
import { NO_TOOL, TOOL_NAMES, answerParams } from '../v5/tool-input';
import base from './fixtures/tools-067a2cec.json';
import { BUDGETS } from './budget';
import { APPLICATIONS_MAX, CHANNELS, COMMENTS_MAX, FIRST_SENDS_PER_DAY, FOLLOW_UPS_PER_DAY, POSTS_MAX, PUBLIC_CHANNELS } from './guards';
import { MATERIALS } from './materials';
import { OFFER_FIELDS } from './offer';
import { FIRST_MAX, OTHER_MAX } from './orders';
import { BRAIN_INSTRUCTIONS, DAY_DESCRIPTION, REPORT_DESCRIPTION } from './tool-text';
import { BRAIN_TOOL_NAMES } from '../v5/tool-input';
import { copyProblem } from './budget';

const skip = !process.env.DATABASE_URL;
after(() => sql().end());

const NOW = new Date('2026-12-09T12:00:00Z');
const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');
const FRONTEND = join(process.cwd(), 'apps', 'frontend');

/** Runs `fn` with EARNKIT_FLAGS set to exactly `flags` (the way the existing flag tests set it), then restores it. */
async function withFlags<T>(flags: string, fn: () => Promise<T>): Promise<T> {
  const saved = process.env.EARNKIT_FLAGS;
  process.env.EARNKIT_FLAGS = flags;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.EARNKIT_FLAGS;
    else process.env.EARNKIT_FLAGS = saved;
  }
}
let n = 0;
/** An installation, linked to a new founder unless `linked` is false. */
async function ctx(linked = true) {
  n++;
  const [b] = linked ? await sql()`INSERT INTO builders (github_id, login) VALUES (${890000 + n}, ${'brain-mcp-' + n}) RETURNING id` : [{ id: null }];
  const [r] = await sql()`INSERT INTO installations (token_hash, builder_id) VALUES (${'brain-mcp-' + n + Math.random()}, ${b.id}) RETURNING id`;
  return { installationId: r.id as number, builderId: b.id as number | null, now: NOW, gh: (async () => new Response('', { status: 404 })) as typeof fetch };
}
type Tool = Awaited<ReturnType<typeof mcpListTools>>[number];
const pinned = (t: Tool) => ({ name: t.name, title: t.title, description_sha256: sha(t.description ?? ''), annotations: t.annotations ?? null, inputSchema: t.inputSchema });
const call = (name: string) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } });
const counts = async (builderId: number | null) => {
  const [c] = await sql()`
    SELECT (SELECT count(*)::int FROM brain_projects WHERE builder_id = ${builderId}) AS projects,
      (SELECT count(*)::int FROM brain_runs WHERE project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${builderId})) AS runs,
      (SELECT count(*)::int FROM brain_events WHERE project_id IN (SELECT id FROM brain_projects WHERE builder_id = ${builderId})) AS events`;
  return [c.projects, c.runs, c.events];
};

// Site v1 put the new direction above the grant tools in llms.txt. The grant part, from its first sentence to the end,
// is still that commit's text byte for byte: under that commit's heading it has that commit's hash.
const grantPart = (t: string) => `# EarnKit\n\n${t.slice(t.indexOf('EarnKit finds the grants'))}`;

test('existing find tool is untouched', { skip }, async () => {
  assert.equal(base.commit, '067a2cec');
  await withFlags('', async () => {
    assert.equal(flagOn('brain'), false);
    const c = await ctx();
    // The tool list: the four names, titles, descriptions (by hash), annotations and input schemas, as that commit served them.
    const tools = await mcpListTools(c);
    assert.deepEqual(tools.map((t) => t.name), ['find', 'track', 'record', 'screen']);
    assert.deepEqual(JSON.parse(JSON.stringify(tools.map(pinned))), base.tools);
    assert.equal(sha((await mcpInstructions(c)) ?? ''), base.instructions_sha256);
    // llms.txt, and the answers to an unknown and to an old tool name.
    assert.ok(LLMS_TEXT.indexOf('EarnKit finds the grants') > LLMS_TEXT.indexOf('\n---\n'));
    assert.equal(sha(grantPart(LLMS_TEXT)), base.llms_sha256);
    assert.equal(sha(grantPart(llmsText())), base.llms_sha256);
    assert.deepEqual(answerParams(call('nope')).answers[0], base.unknown_tool);
    assert.deepEqual(answerOldTools(call('score')).answers[0], base.old_tool);
    assert.equal(NO_TOOL('nope'), 'No tool nope. The tools are find, track, record and screen.');
    assert.equal(NO_TOOL(''), 'No tool by that name. The tools are find, track, record and screen.');
    assert.deepEqual([...TOOL_NAMES], ['find', 'track', 'record', 'screen']);
  });
  // With `brain` on, by EARNKIT_FLAGS or for one caller, everything is still exactly that.
  const same = async () => {
    assert.equal(flagOn('brain'), true);
    const c = await ctx();
    assert.deepEqual(JSON.parse(JSON.stringify((await mcpListTools(c)).map(pinned))), base.tools);
    assert.equal(sha((await mcpInstructions(c)) ?? ''), base.instructions_sha256);
    assert.equal(sha(grantPart(llmsText())), base.llms_sha256);
    assert.deepEqual(answerParams(call('nope')).answers[0], base.unknown_tool);
    assert.deepEqual(answerOldTools(call('score')).answers[0], base.old_tool);
  };
  await withFlags('brain', same);
  await withFlags('', () => withBrainCaller(true, same));
  // The existing find and track test files are byte for byte those of 067a2cec: by their pinned hashes, and by git
  // itself where the commit can be read (a checkout without history has only the hashes).
  const files = Object.keys(base.test_files_sha256) as (keyof typeof base.test_files_sha256)[];
  assert.deepEqual(files, ['lib/v5/find.test.ts', 'lib/v5/track-project.test.ts', 'lib/v5/track.test.ts', 'lib/v6/find-record.test.ts', 'lib/v6/track-import.test.ts', 'lib/v6/track-states.test.ts']);
  for (const f of files) assert.equal(sha(readFileSync(join(FRONTEND, f))), base.test_files_sha256[f], f);
  const git = (args: string[]): string => execFileSync('git', args, { cwd: FRONTEND, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  let hasCommit = true;
  try {
    git(['cat-file', '-e', '067a2cec^{commit}']);
  } catch {
    hasCommit = false;
  }
  if (hasCommit) assert.equal(git(['diff', '--name-only', '067a2cec', '--', ...files]), '');
});

test('checkin, report and money at /mcp get the unknown-tool answer, brain on or off, and make nothing', { skip }, async () => {
  const probe = async () => {
    const c = await ctx();
    const before = await counts(c.builderId);
    const unknown = await mcpCall(c, 'no-such-tool', { role: 'chief' });
    assert.equal(unknown.isError, true);
    for (const [name, args] of [['checkin', { role: 'chief', idea: 'An idea' }], ['report', { role: 'chief', outcome: 'done' }], ['money', {}]] as const) {
      // Through the server object.
      const r = await mcpCall(c, name, args);
      assert.deepEqual([r.isError, r.text, r.reply], [true, unknown.text.replaceAll('no-such-tool', name), unknown.reply], name);
      // At the route, before the server: the unknown-tool line, word for word what 067a2cec answered.
      const a = answerParams(call(name));
      assert.equal(a.rest, null, name);
      assert.deepEqual(JSON.parse(JSON.stringify(a.answers[0]).replaceAll(name, 'nope')), base.unknown_tool, name);
    }
    assert.deepEqual(answerParams(call('checkin')).answers, [base.unknown_checkin]);
    assert.deepEqual(answerParams(call('report')).answers, [base.unknown_report]);
    assert.deepEqual(await counts(c.builderId), before);
    assert.equal((await sql()`SELECT 1 FROM rate_windows WHERE key = ${'mcp:' + c.installationId}`).length, 0);
  };
  await withFlags('', probe);
  await withFlags('brain', probe);
  await withFlags('', () => withBrainCaller(true, probe));
  // `brain` is a known flag and not a preview flag: a client name can earn the preview, never `brain`.
  assert.ok((FLAGS as readonly string[]).includes('brain'));
  assert.equal(PREVIEW_FLAGS.includes('brain'), false);
  await withFlags('', () => withFlagPreview(true, async () => assert.equal(flagOn('brain'), false)));
});

// Brain v2.0 task 15: the server at the brain address.
test('the brain server lists exactly day and report, inside the tool list budget, and none of the grant tools', { skip }, async () => {
  const c = { ...(await ctx()), scope: 'brain' as const };
  const tools = await mcpListTools(c);
  assert.deepEqual(tools.map((t) => t.name), ['day', 'report']);
  assert.deepEqual([...BRAIN_TOOL_NAMES], ['day', 'report']);
  assert.deepEqual(tools.map((t) => Object.keys((t.inputSchema as { properties: object }).properties)), [
    ['project', 'usage_pct', 'read', 'idea', 'name', 'new_project'],
    ['project', 'key', 'usage_pct', 'results', 'drafts', 'people', 'taps', 'events'],
  ]);
  const instructions = (await mcpInstructions(c)) ?? '';
  assert.equal(instructions, BRAIN_INSTRUCTIONS);
  const size = JSON.stringify({ instructions, tools }).length;
  assert.ok(size <= BUDGETS.tool_list.chars, String(size));
  for (const t of [instructions, ...tools.map((x) => x.description ?? '')]) assert.equal(copyProblem(t), null);
  // The grant tools are unknown here, at the server and at the route's own check.
  for (const name of ['find', 'track', 'record', 'screen', 'checkin', 'money']) {
    assert.equal((await mcpCall(c, name, {})).isError, true, name);
    const a = answerParams(call(name), [], 'brain');
    assert.equal(a.rest, null);
    assert.equal(JSON.stringify(a.answers[0]).includes(`No tool ${name}. The tools are day and report.`), true, name);
  }
  assert.equal(answerParams(call('day'), [], 'brain').answers.length, 0);
  assert.equal(NO_TOOL('', 'brain'), 'No tool by that name. The tools are day and report.');
  // A real call goes through: a founder with no project is told how one starts.
  const r = await mcpCall(c, 'day', {});
  assert.deepEqual([r.isError, r.reply!.reason], [true, 'no_project']);
  assert.match((await mcpCall(c, 'report', {})).reply!.agent_note as string, /results, drafts, people, taps or events/);
});

test('every number in the brain tools\' text is built from the constant the code checks', () => {
  const allowed = new Set([FIRST_MAX, OTHER_MAX, POSTS_MAX, COMMENTS_MAX, APPLICATIONS_MAX, FIRST_SENDS_PER_DAY, FOLLOW_UPS_PER_DAY, 24].map(String));
  for (const t of [BRAIN_INSTRUCTIONS, DAY_DESCRIPTION, REPORT_DESCRIPTION]) for (const n of t.match(/\d+/g) ?? []) assert.ok(allowed.has(n), `${n} in: ${t.slice(0, 40)}`);
  assert.ok(REPORT_DESCRIPTION.includes(`at most ${FIRST_MAX} first messages, ${OTHER_MAX} others, ${POSTS_MAX} post, ${COMMENTS_MAX} comments and ${APPLICATIONS_MAX} applications`));
  assert.ok(REPORT_DESCRIPTION.includes(`At most ${FIRST_SENDS_PER_DAY} first messages and ${FOLLOW_UPS_PER_DAY} follow-ups`));
  // A yes counts in a later report, and the text says so.
  assert.ok(REPORT_DESCRIPTION.includes('A tap allows nothing in the report that carries it.') && !/in or after the report/.test(REPORT_DESCRIPTION));
  for (const word of [...CHANNELS, ...PUBLIC_CHANNELS, ...MATERIALS, 'post', 'comment', 'application', 'program', ...OFFER_FIELDS]) assert.ok(REPORT_DESCRIPTION.includes(word), word);
});

test('the rate limit applies to the brain tools at /mcp/brain', { skip }, async () => {
  const c = { ...(await ctx()), scope: 'brain' as const };
  await sql()`INSERT INTO rate_windows (key, window_start, count) VALUES (${'mcp:' + c.installationId}, ${windowStart(NOW, 3_600_000)}, 119)`;
  // Call 120 goes through and is counted; the 121st is the limit line for both tools, and nothing is written.
  assert.equal((await mcpCall(c, 'day', {})).reply!.reason, 'no_project');
  const before = await counts(c.builderId);
  for (const [name, args] of [['day', { idea: 'A thing' }], ['report', { events: [{ type: 'note_made' }] }]] as const) {
    const r = await mcpCall(c, name, args);
    // The words are the grant server's, whichever reply shape the flags give them.
    assert.deepEqual([r.isError, r.text.includes("Your agent has used this hour's limit. Try again in about 60 minutes."), (r.structured as { retry_after_seconds: number }).retry_after_seconds], [true, true, 3_600], name);
  }
  assert.deepEqual(await counts(c.builderId), before);
  assert.equal((await mcpCall({ ...c, now: new Date(NOW.getTime() + 3_600_000) }, 'day', {})).reply!.reason, 'no_project');
});
