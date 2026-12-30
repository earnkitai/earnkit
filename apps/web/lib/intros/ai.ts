import Anthropic from '@anthropic-ai/sdk'
import { sql } from '../db'
import { DAY_MS, oneAtATime, type Tx } from './base'
import { fakeAi, fakeAiOn } from './fake-ai'

/**
 * Asking Claude for a draft (v8.1). It has no tools and decides nothing: what comes back is data, checked like something typed, and
 * nobody sees it before a person said yes to it. No key, no answer in time, a refusal, or an answer cut short: null, and everything
 * goes on without one. What is sent and what comes back is never logged.
 */
export type Question = { /** What to do. Our words only. */ system: string; /** Theirs. Goes in as JSON between tags, and system says that it is data. */ data: unknown; tag: string; schema: Record<string, unknown>; maxTokens: number; ms: number; retries: number }
/** As much of the SDK as we use, so that a test can bring its own. */
export type Model = (body: Anthropic.MessageCreateParamsNonStreaming, o: { timeout: number; maxRetries: number }) => Promise<Pick<Anthropic.Message, 'stop_reason' | 'content'>>

const key = () => process.env.KIT_ANTHROPIC_KEY?.trim() || null
export const aiOn = (): boolean => fakeAiOn() || !!key()

const claude: Model = (body, o) => new Anthropic({ apiKey: key(), logLevel: 'off' }).messages.create(body, o)

/** The answer as JSON, not checked yet. Never throws. */
export async function askModel(q: Question, model: Model = fakeAiOn() ? fakeAi.answer : claude): Promise<unknown> {
  // No "<" of theirs, so nothing in it can close the tag.
  const data = JSON.stringify(q.data).replace(/</g, '\\u003c')
  try {
    const r = await model(
      {
        model: 'claude-haiku-5-5', max_tokens: q.maxTokens, system: q.system, messages: [{ role: 'user', content: `<${q.tag}>\n${data}\n</${q.tag}>` }],
        output_config: { format: { type: 'json_schema', schema: q.schema }, effort: 'low' },
      },
      { timeout: q.ms, maxRetries: q.retries },
    )
    if (r.stop_reason !== 'end_turn') return null
    return JSON.parse(r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''))
  } catch (e) {
    console.error(`intros: model failed ${e instanceof Anthropic.APIError ? (e.status ?? 'no answer') : e instanceof Error ? e.name : 'unknown'}`)
    return null
  }
}

/** Takes one of the day's tries, over everyone, and of one person's own: its id, or null when either is used up. Counted before asking, so that a try that fails counts too. */
export const takeTry = (what: 'makes' | 'suggest', aDay: number, now: Date, own?: { personId: number; aDay: number }): Promise<number | null> =>
  sql.begin(async (t) => {
    const tx = t as unknown as Tx
    await oneAtATime(tx, 'ai')
    const dayAgo = new Date(now.getTime() - DAY_MS)
    await tx`delete from intro_ai where at <= ${dayAgo} and what = 'makes'`
    const [{ n, mine }] = await tx`select count(*)::int as n, (count(*) filter (where person_id = ${own?.personId ?? null}))::int as mine from intro_ai where what = ${what} and at > ${dayAgo}`
    if (n >= aDay || (own && mine >= own.aDay)) return null
    const [r] = await tx`insert into intro_ai (what, at, person_id) values (${what}, ${now}, ${own?.personId ?? null}) returning id`
    return Number(r.id)
  })
