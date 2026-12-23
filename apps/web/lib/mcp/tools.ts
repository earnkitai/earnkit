import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { PriceSet } from '../prices'
import { searchCreators } from '../search'
import { lookup, type LookupResult } from '../lookup'
import { allowColdLookup } from '../rate-limit'
import { siteUrl } from '../site'
import { TOPICS } from '../worth/topics'
import { prices as defaultPrices, rangeWords } from '../worth/worth'

type Prices = PriceSet

export type FoundCreator = { handle: string; name: string; reach: number | null; prices: Prices; url: string }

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
  const creators = found.map((c) => {
    const d = defaultPrices(c.reach)
    return {
      handle: c.handle,
      name: c.name,
      reach: c.reach,
      prices: {
        post: c.pricePost,
        video: c.priceVideo ?? d.video,
        podcast: c.pricePodcast ?? d.podcast,
        quote: c.priceQuote ?? d.quote,
        reply: c.priceReply ?? d.reply,
      },
      url: pageUrl(c.handle),
    }
  })
  return { creators, text: creators.map((c) => line(c.handle, c.prices.post, c.reach ?? 0)).join('\n') }
}

const MESSAGES = {
  too_few_posts: 'Not enough recent posts to price yet.',
  protected: 'This account is private.',
  not_found: 'No X account with that handle.',
  invalid: "That isn't an X handle.",
  paused: 'Lookups are paused right now. Try again soon.',
  busy: 'Lots of lookups today. Try again tomorrow.',
} as const

export type WorthOut = { kind: LookupResult['kind']; text: string } & Record<string, unknown>

/** The Home lookup, for an agent. Same spend guard and per-IP cold limit as /api/worth. */
async function worthLookup(args: { handle: string }, ip: string): Promise<WorthOut> {
  const r = await lookup(String(args.handle ?? '').slice(0, 200), { allowCold: () => allowColdLookup(ip) })
  switch (r.kind) {
    case 'member':
      return {
        kind: r.kind,
        handle: r.handle,
        name: r.name,
        reach: r.reach,
        prices: r.prices,
        url: pageUrl(r.handle),
        text: line(r.handle, r.prices.post, r.reach),
      }
    case 'claimable':
    case 'other': {
      const range = r.kind === 'other' ? r.range : { low: r.prices.post, high: r.prices.post }
      const words = rangeWords(range)
      const claimUrl = `${siteUrl()}/claim`
      return {
        kind: r.kind,
        handle: r.handle,
        name: r.name,
        reach: r.reach,
        range,
        onEarnKit: false,
        claimUrl,
        text: `@${r.handle}: ${words} a post, ${n(r.reach)} see a typical one. Not on EarnKit yet. Claim: ${claimUrl}`,
      }
    }
    default:
      return { kind: r.kind, text: MESSAGES[r.kind] }
  }
}

const FIND_DOWN = 'Search is unavailable right now. Try again soon.'
const WORTH_DOWN = 'Lookups are unavailable right now. Try again soon.'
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

export async function worthTool(args: { handle: string }, ip: string): Promise<WorthOut> {
  try {
    return await worthLookup(args, ip)
  } catch (err) {
    fail(err)
    return { kind: 'busy', text: WORTH_DOWN, error: true }
  }
}

const asContent = (o: { text: string }) => ({
  content: [{ type: 'text' as const, text: o.text }],
  structuredContent: o as unknown as Record<string, unknown>,
})

/** The two public, read-only tools. */
export function registerTools(server: McpServer, ip: string) {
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
  server.registerTool(
    'worth',
    {
      description:
        'Check what an X account is worth. A member returns reach and prices (USD per post, video, podcast). Anyone else returns a rough "about $X" a post, "not on EarnKit yet", and the claim URL.',
      inputSchema: { handle: z.string().max(200).describe('X handle, with or without @') },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => asContent(await worthTool(args, ip)),
  )
}
