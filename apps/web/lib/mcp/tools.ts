import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { filledIn, introPath, type Told } from '../intro-link'
import { FIELDS, FIELD_LABEL, INTRO_PRICE, KIND_LABEL, MAX_OTHER, MAX_PICKS, MEETS, MEET_LABEL } from '../intro-terms'
import { introsOn } from '../intros/base'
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

const choices = (all: readonly string[], label: Record<string, string>) => all.filter((k) => k !== 'other').map((k) => label[k]).join(', ')
const REFUND = "they get all of it back if it's not the right person, or if the two don't meet (EarnKit checks that with the other person, for at most 3 days)"

/** What an assistant is told about EarnKit when it connects, while intros are on. */
export const INSTRUCTIONS = `EarnKit introduces founders to people who already want what they build. Asking is free. A meeting is $${INTRO_PRICE}, paid only after that person said yes, and ${REFUND}.

Use get_intro when someone wants to meet people who may need what they build, or needs something and would like to meet someone who builds it. It gives you a link with their answers filled in. They look it over, add their website and email, and send it themselves. Until they do, nobody has been asked anything.

Say only what is true: EarnKit looks for someone, and emails them when that person would like to meet. Never promise that someone will be found, or will buy. You can't look up how an intro is going: news comes by email.

Creators are the extra: find_creators lists people on X who take paid posts about a product.`

/** The form of /intro in a link. Nothing is stored or sent, and nobody hears of it. */
export function getIntroTool(told: Told): { url: string; text: string } {
  const url = `${siteUrl()}${introPath(told)}`
  const q = new URL(url).searchParams
  const f = filledIn({ meet: q.getAll('meet'), you: q.getAll('you'), build: q.getAll('build'), need: q.getAll('need') })
  const open = [!f.meets && 'who they would love to meet', !f.kind && 'which one they are', !f.builds && 'what they build', !f.needs && 'what they need'].filter(Boolean)
  return {
    url,
    text: [
      `The link, with their answers filled in: ${url}`,
      `They look it over, add their website and email, and send it.${open.length ? ` It still asks ${open.join(', ')}.` : ''} Nobody has been asked anything yet.`,
      `Asking is free. EarnKit emails them when someone would like to meet. A meeting is $${INTRO_PRICE}, paid only after that person said yes, and ${REFUND}.`,
    ].join('\n'),
  }
}

const said = z.string().max(300)
function registerIntro(server: McpServer) {
  const [meet, kind, field] = [choices(MEETS, MEET_LABEL), choices(MEETS, KIND_LABEL), choices(FIELDS, FIELD_LABEL)]
  server.registerTool(
    'get_intro',
    {
      title: 'Get an intro',
      description: `Start an introduction to someone who needs what this person builds. Returns one link to EarnKit with their answers filled in, for them to check and send. Stores nothing, contacts nobody and moves no money. Asking is free; a meeting is $${INTRO_PRICE}, paid only after that person said yes, and ${REFUND}. Don't promise that someone will be found or will buy. Use what they told you, and leave out what you don't know: the page asks. Anything that isn't one of the choices is kept as their own words, up to ${MAX_OTHER} characters. Leave names, email addresses and anything private out.`,
      inputSchema: {
        meet: z.array(said).min(1).max(10).describe(`Who they would love to meet, up to ${MAX_PICKS}. Choices: ${meet}. Or a few words of their own.`),
        kind: said.optional().describe(`Which one they are themselves. Choices: ${kind}. Or a few words of their own.`),
        builds: said.optional().describe(`What they build. Choices: ${field}. Or a few words of their own.`),
        needs: z.array(said).max(10).optional().describe(`What they need themselves right now, up to ${MAX_PICKS}. Being introduced to someone who builds it is free. Choices: ${field}. An empty list when they need nothing; leave it out when you don't know.`),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (args) => {
      const out = getIntroTool(args)
      return { content: [{ type: 'text' as const, text: out.text }], structuredContent: { url: out.url } }
    },
  )
}

/** What the server says of itself. Asked at each request, as it follows the switch. */
export const serverInfo = (): { version: string; instructions?: string } => (introsOn() ? { version: '8.1.0', instructions: INSTRUCTIONS } : { version: '8.0.0' })

/** The public, read-only tools. While intros are off, find_creators alone. */
export function registerTools(server: McpServer) {
  if (introsOn()) registerIntro(server)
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
