import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { registerTools } from '../../lib/mcp/tools'
import { clientIp, makeLimiter } from '../../lib/rate-limit'

/**
 * EarnKit's public MCP server: find_creators and worth, read-only, no sign-in. Stateless: a new server and
 * transport per request. Only the exact path /mcp is served here; /mcp/brain and the rest still pass
 * through to the old app.
 */
export const dynamic = 'force-dynamic'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, accept, mcp-protocol-version',
}
const NO_STORE = { 'Cache-Control': 'no-store', ...CORS }

// Per client IP, shared by both tools. The cold-lookup limit for X calls sits on top of this (lib/mcp/tools.ts).
const allow = makeLimiter(20, 60_000)

const rpcError = (status: number, message: string, headers: Record<string, string> = {}) =>
  Response.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }, { status, headers: { ...headers, ...NO_STORE } })

const notAllowed = () =>
  Response.json(
    { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed. Send requests with POST.' } },
    { status: 405, headers: { Allow: 'POST, OPTIONS', ...NO_STORE } },
  )

export async function POST(request: Request) {
  const ip = clientIp(request.headers)
  if (!allow(ip)) return rpcError(429, 'Too many requests. Try again in a minute.', { 'Retry-After': '60' })

  // Read the body once; the transport gets the parsed value so it never reads the stream again.
  const text = await request.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = undefined
  }
  // Protocol 2025-06-18 has no batching.
  if (Array.isArray(parsed)) return rpcError(400, 'Batch requests are not supported. Send one request at a time.')

  // The transport wants both types in Accept; every client that posts JSON is served.
  const headers = new Headers(request.headers)
  headers.set('accept', 'application/json, text/event-stream')
  const req = new Request(request.url, { method: 'POST', headers, body: text })

  const server = new McpServer({ name: 'earnkit', version: '7.0.3' })
  registerTools(server, ip)
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  const res = await transport.handleRequest(req, parsed === undefined ? undefined : { parsedBody: parsed })
  const out = new Headers(res.headers)
  for (const [k, v] of Object.entries(NO_STORE)) out.set(k, v)
  return new Response(res.body, { status: res.status, headers: out })
}

export const GET = notAllowed
export const DELETE = notAllowed
export const PUT = notAllowed
export const PATCH = notAllowed
export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS })
}
