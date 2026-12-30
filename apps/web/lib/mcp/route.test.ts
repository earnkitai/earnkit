import { test } from 'node:test'
import assert from 'node:assert/strict'
import { POST, GET } from '../../app/mcp/route'

const call = (ip: string, body: unknown) =>
  POST(
    new Request('http://localhost:3107/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )
const list = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }

test('the 21st request in a minute from one IP is a 429 JSON-RPC error', async () => {
  for (let i = 0; i < 20; i++) assert.equal((await call('7.7.7.7', list)).status, 200)
  const r = await call('7.7.7.7', list)
  assert.equal(r.status, 429)
  assert.deepEqual(await r.json(), { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Too many requests. Try again in a minute.' } })
  // Another IP is unaffected.
  assert.equal((await call('7.7.7.8', list)).status, 200)
})

test('a JSON-RPC batch is a 400 JSON-RPC error', async () => {
  const r = await call('7.7.7.9', [list, list])
  assert.equal(r.status, 400)
  const b = await r.json()
  assert.equal(b.jsonrpc, '2.0')
  assert.equal(b.id, null)
  assert.equal(b.error.code, -32000)
})

test('a single request still works after the body is read once', async () => {
  const r = await call('7.7.7.10', list)
  assert.equal(r.status, 200)
  assert.deepEqual((await r.json()).result.tools.map((t: { name: string }) => t.name), ['get_intro', 'find_creators'])
})

test('with the switch off it is the server of before: one tool, no instructions', async () => {
  const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }
  const ask = async () => [(await (await call('7.7.7.12', init)).json()).result, (await (await call('7.7.7.12', list)).json()).result.tools] as const
  const [on] = await ask()
  assert.equal(on.serverInfo.version, '8.1.0')
  assert.match(on.instructions, /get_intro/)
  process.env.KIT_INTROS = '0'
  try {
    const [off, tools] = await ask()
    assert.deepEqual([off.serverInfo, off.instructions, tools.length, tools[0].name], [{ name: 'earnkit', version: '8.0.0' }, undefined, 1, 'find_creators'])
  } finally {
    delete process.env.KIT_INTROS
  }
})

test('the removed worth tool is an error, never an answer', async () => {
  const r = await call('7.7.7.11', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'worth', arguments: { handle: 'maya_builds' } } })
  const b = await r.json()
  assert.ok(b.error || b.result?.isError)
  assert.doesNotMatch(JSON.stringify(b), /\$\d/)
})

test('GET is 405', async () => {
  assert.equal((GET() as Response).status, 405)
})
