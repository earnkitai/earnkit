import { test, expect } from '@playwright/test';
import { seed } from './helpers/seed';

test.describe.configure({ mode: 'serial' });

const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
let n = 0;
const rpc = (method: string, params: object = {}) => ({ jsonrpc: '2.0', id: ++n, method, params });

test.beforeAll(async () => {
  await seed(true);
});

test('initialize, tools/list has exactly two tools, find_creators answers', async ({ request }) => {
  const init = await request.post('/mcp', {
    headers: HEADERS,
    data: rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } }),
  });
  expect(init.status()).toBe(200);
  expect((await init.json()).result.serverInfo.name).toBe('earnkit');

  const list = await request.post('/mcp', { headers: HEADERS, data: rpc('tools/list') });
  const tools = (await list.json()).result.tools as { name: string }[];
  expect(tools.map((t) => t.name).sort()).toEqual(['find_creators', 'worth']);

  const call = await request.post('/mcp', {
    headers: HEADERS,
    data: rpc('tools/call', { name: 'find_creators', arguments: { topic: 'Dev tools' } }),
  });
  const body = await call.json();
  expect(body.result.structuredContent.creators.map((c: { handle: string }) => c.handle)).toEqual(['devtom']);
  expect(body.result.content[0].text).toContain('@devtom: $210 a post, 42,000 see a typical one. Book: ');
});

test('worth answers for a member', async ({ request }) => {
  const call = await request.post('/mcp', {
    headers: HEADERS,
    data: rpc('tools/call', { name: 'worth', arguments: { handle: 'maya_builds' } }),
  });
  const body = await call.json();
  expect(body.result.structuredContent.kind).toBe('member');
});

test('a client that sends only Accept: application/json is still served', async ({ request }) => {
  const res = await request.post('/mcp', { headers: { 'content-type': 'application/json', accept: 'application/json' }, data: rpc('tools/list') });
  expect(res.status()).toBe(200);
});

test('GET and DELETE on /mcp are 405', async ({ request }) => {
  expect((await request.get('/mcp')).status()).toBe(405);
  expect((await request.delete('/mcp')).status()).toBe(405);
});

// Needs a legacy origin on the server: run with KIT_LEGACY_ORIGIN pointing at a stub that answers /mcp/brain with "legacy-brain".
test('/mcp/brain still passes through to the old app, /mcp does not', async ({ request }) => {
  test.skip(!process.env.KIT_LEGACY_ORIGIN, 'set KIT_LEGACY_ORIGIN to a stub legacy server');
  const brain = await request.post('/mcp/brain', { headers: HEADERS, data: rpc('tools/list') });
  expect(await brain.text()).toBe('legacy-brain');
  const mine = await request.post('/mcp', { headers: HEADERS, data: rpc('tools/list') });
  expect((await mine.json()).result.tools).toHaveLength(2);
});

test('/mcp has no OAuth metadata (404); the bare form and the /mcp/brain form still reach the old app', async ({ request }) => {
  test.skip(!process.env.KIT_LEGACY_ORIGIN, 'set KIT_LEGACY_ORIGIN to a stub legacy server');
  expect((await request.get('/.well-known/oauth-protected-resource/mcp')).status()).toBe(404);
  expect((await request.head('/.well-known/oauth-protected-resource/mcp')).status()).toBe(404);
  const bare = await request.get('/.well-known/oauth-protected-resource');
  expect(await bare.text()).toBe('legacy-resource');
  const brain = await request.get('/.well-known/oauth-protected-resource/mcp/brain');
  expect(await brain.text()).toBe('legacy-resource');
});
