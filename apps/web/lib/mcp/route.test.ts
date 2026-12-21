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
  assert.equal((await r.json()).result.tools.length, 2)
})

test('GET is 405', async () => {
  assert.equal((GET() as Response).status, 405)
})
