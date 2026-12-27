import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { PriceSet } from '../prices'
import { searchCreators } from '../search'
import { siteUrl } from '../site'
import { TOPICS } from '../worth/topics'

export type FoundCreator = { handle: string; name: string; reach: number | null; prices: PriceSet; url: string }

const n = (v: number) => v.toLocaleString('en-US')
const pageUrl = (handle: string) => `${siteUrl()}/@${handle}`
const line = (handle: string, post: number, reach: number) =>
  `@${handle}: $${n(post)} a post, ${n(reach)} see a typical one. Book: ${pageUrl(handle)}`

async function findCreators(args: { query?: string; topic?: string; max_price?: number }): Promise<{
  creators: FoundCreator[]
  text: string
}> {
  const found = await searchCreators({ q: args.query, topic: args.topic, maxPrice: args.max_price })
  if (found.length === 0) return { creators: [], text: 'No creators match yet.' }
  const creators: FoundCreator[] = found.map((c) => ({ handle: c.handle, name: c.name, reach: c.reach, prices: c.prices, url: pageUrl(c.handle) }))
  return { creators, text: found.map((c) => line(c.handle, c.pricePost, c.reach)).join('\n') }
}

const FIND_DOWN = 'Search is unavailable right now. Try again soon.'
// An unexpected error never reaches the agent: a fixed line, and only the error name in the log.
function fail(err: unknown) {
  console.error('mcp: tool failed', err instanceof Error ? err.name : typeof err)
}

export async function findCreatorsTool(args: Parameters<typeof findCreators>[0]) {
  try {
    return await findCreators(args)
  } catch (err) {
    fail(err)
    return { creators: [] as FoundCreator[], text: FIND_DOWN, error: true }
  }
}

/** The public, read-only tool. */
export function registerTools(server: McpServer) {
  server.registerTool(
    'find_creators',
    {
      description:
        'Find X creators to promote a product. Live EarnKit members only. Prices are USD per post, paid in USDC on Base. Each result has a page URL to book.',
      inputSchema: {
        query: z.string().max(60).optional().describe('Words to match in name, handle, bio or topics'),
        topic: z.enum(TOPICS).optional().describe('One of: ' + TOPICS.join(', ')),
        max_price: z.number().positive().optional().describe('Highest post price in USD'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const out = await findCreatorsTool(args)
      return { content: [{ type: 'text' as const, text: out.text }], structuredContent: out as unknown as Record<string, unknown> }
    },
  )
}
