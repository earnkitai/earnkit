/**
 * /mcp is public and needs no OAuth, so its protected-resource metadata does not exist. Without this the
 * legacy app answers (its /mcp is a different, signed-in resource) and clients start a sign-in. Only this exact
 * path: the bare form and /mcp/brain still reach the old app.
 */
export const dynamic = 'force-dynamic'

const notFound = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })

export const GET = notFound
export const HEAD = notFound
