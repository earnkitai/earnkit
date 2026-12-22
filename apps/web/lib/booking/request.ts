import { sql } from '../db'
import { now as clockNow } from '../clock'
import { liveCreatorByHandle } from '../creator'
import { normaliseHandle } from '../handle'
import { BAD_EMAIL, setEmailFor } from '../home'
import { currentChainId } from '../chain/config'
import { canRequest } from '../request-rules'
import { insertRequest } from './store'
import { dueDateError, MAX_OPEN_REQUESTS, MIN_PRICE_CENTS, type Format } from './machine'
import { newCode } from './code'

/**
 * The founder's request (v7.2): a free ask. No money moves, no PaymentInfo is built, the escrow is not called.
 * createRequest checks everything again on the server (the sheet only helps), from the creator's own row: the
 * offer is the founder's number and a bad one is refused, never replaced by a price from the client.
 */

export const MAX_BRIEF = 1000
const MAX_LINK = 500
const MAX_OFFER_CENTS = 100_000_00
const BAD_LINK = 'Use an https link.'
const BAD_TAG = 'Use an X handle, like @draftbase.'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const FORMAT_WORD: Record<Format, string> = { post: 'posts', video: 'videos', podcast: 'podcasts' }

export type RequestInput = {
  handle: string
  format: string
  brief: string
  offerCents: number
  /** YYYY-MM-DD, or a full ISO time. */
  preferredAt: string
  mustLink?: string
  mustTag?: string
  email?: string
}

/**
 * Requests one person may send a minute: 10. KIT_BOOK_PER_MINUTE overrides it outside production only (e2e
 * sends as one person often); in production it is ignored.
 */
export function bookPerMinute(env: Record<string, string | undefined> = process.env): number {
  if (env.NODE_ENV === 'production') return 10
  const n = Number(env.KIT_BOOK_PER_MINUTE)
  return Number.isInteger(n) && n > 0 ? n : 10
}

/** A link the founder typed: https, no credentials, at most 500 characters. Null when blank. */
export function cleanLink(raw: unknown): string | null | { error: string } {
  const s = typeof raw === 'string' ? raw.trim() : ''
  if (!s) return null
  if (s.length > MAX_LINK) return { error: BAD_LINK }
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return { error: BAD_LINK }
    return u.toString()
  } catch {
    return { error: BAD_LINK }
  }
}

/** An X handle the post must tag: the @ is dropped, 1 to 15 of [A-Za-z0-9_]. Null when blank. */
export function cleanTag(raw: unknown): string | null | { error: string } {
  const s = typeof raw === 'string' ? raw.trim().replace(/^@/, '') : ''
  if (!s) return null
  return /^[A-Za-z0-9_]{1,15}$/.test(s) ? s : { error: BAD_TAG }
}

function parseDate(raw: unknown): Date {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(raw)) return new Date(NaN)
  return new Date(raw.length === 10 ? `${raw}T00:00:00Z` : raw)
}

export async function createRequest(founderXId: string, input: RequestInput, now: Date = clockNow()): Promise<{ code: string } | { error: string }> {
  const i = (input ?? {}) as Partial<RequestInput>
  const h = normaliseHandle(typeof i.handle === 'string' ? i.handle : '')
  const page = h ? await liveCreatorByHandle(h) : null
  const who = `@${page?.handle ?? h ?? 'they'}`
  const format = i.format
  if (format !== 'post' && format !== 'video' && format !== 'podcast') return { error: `${who} doesn't take that.` }
  if (page && !page.formats.includes(format)) return { error: `${who} doesn't take ${FORMAT_WORD[format]}.` }

  const text = typeof i.brief === 'string' ? i.brief.trim() : ''
  if (!text) return { error: 'Add a brief.' }
  if (text.length > MAX_BRIEF) return { error: 'Keep the brief under 1,000 characters.' }
  const offer = i.offerCents
  if (typeof offer !== 'number' || !Number.isSafeInteger(offer) || offer < MIN_PRICE_CENTS) return { error: 'Offer at least $1.' }
  if (offer > MAX_OFFER_CENTS) return { error: 'Offer at most $100,000.' }
  const when = parseDate(i.preferredAt)
  const late = dueDateError(when, now)
  if (late) return { error: late }
  const link = cleanLink(i.mustLink)
  if (link && typeof link === 'object') return link
  const tag = cleanTag(i.mustTag)
  if (tag && typeof tag === 'object') return tag
  const mail = typeof i.email === 'string' ? i.email.trim() : ''
  if (mail && (mail.length > 254 || !EMAIL.test(mail))) return { error: BAD_EMAIL }

  const [founder] = await sql`select id, x_followers, x_verified from creators where x_user_id = ${founderXId}`
  if (!founder) return { error: 'Sign in again.' }
  const [c] = h ? await sql`select id from creators where handle_lc = ${h} and live = true` : []
  if (c && Number(c.id) === Number(founder.id)) return { error: "You can't request yourself." }
  if (!c || !page) return { error: `${who} isn't taking requests.` }

  const ok = canRequest(
    { followers: founder.x_followers == null ? null : Number(founder.x_followers), verified: founder.x_verified == null ? null : founder.x_verified === true },
    page.rule,
    page.handle,
  )
  if ('error' in ok) return ok

  // One transaction per founder: the count and the insert can't interleave with another send.
  const made = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('kit.open_requests'), ${Number(founder.id)}::int)`
    const [{ n }] = await tx`
      select count(*)::int as n from bookings
      where chain_id = ${currentChainId()} and founder_id = ${founder.id} and creator_id = ${c.id} and state in ('requested', 'countered', 'accepted')`
    if (n >= MAX_OPEN_REQUESTS) return { error: `You have ${MAX_OPEN_REQUESTS} open requests to ${who}. Wait for an answer.` }
    return insertRequest(
      {
        code: newCode(),
        creatorId: Number(c.id),
        founderId: Number(founder.id),
        format,
        brief: text,
        priceCents: offer,
        preferredAt: when,
        link,
        mustTag: tag,
        now,
      },
      tx as unknown as Parameters<typeof insertRequest>[1],
    )
  })
  if ('error' in made) return made
  const b = made
  if (mail) {
    const r = await setEmailFor(founderXId, mail)
    if ('error' in r) console.error('request: email not saved')
  }
  return { code: b.code }
}
