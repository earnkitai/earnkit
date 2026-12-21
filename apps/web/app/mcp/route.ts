import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { registerTools } from '../../lib/mcp/tools'
import { clientIp } from '../../lib/rate-limit'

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

const notAllowed = () =>
  Response.json(
    { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed. Send requests with POST.' } },
    { status: 405, headers: { Allow: 'POST, OPTIONS', ...NO_STORE } },
  )

export async function POST(request: Request) {
  // The transport wants both types in Accept; every client that posts JSON is served.
  const headers = new Headers(request.headers)
  headers.set('accept', 'application/json, text/event-stream')
  const req = new Request(request, { headers })

  const server = new McpServer({ name: 'earnkit', version: '7.0.3' })
  registerTools(server, clientIp(request.headers))
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await server.connect(transport)
  const res = await transport.handleRequest(req)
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
