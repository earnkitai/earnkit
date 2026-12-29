import { createHmac, timingSafeEqual } from 'node:crypto'
import { cookies } from 'next/headers'
import { sql } from '../db'
import { currentChainId } from '../chain/config'
import type { XUserProfile } from '../x/provider'

export const SESSION_COOKIE = 'kit_session'
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60 // seconds
const DEV_SECRET = 'earnkit-dev-only-secret-do-not-use-in-production'

export type Session = { xUserId: string; handle: string }

export function authSecret(): string {
  const s = process.env.KIT_AUTH_SECRET
  if (s) return s
  if (process.env.NODE_ENV === 'production') throw new Error('KIT_AUTH_SECRET is not set')
  return DEV_SECRET
}

const mac = (body: string) => createHmac('sha256', authSecret()).update(body).digest('base64url')

export function signSession(s: Session, now: number = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ xUserId: s.xUserId, handle: s.handle, iat: now })).toString('base64url')
  return `${body}.${mac(body)}`
}

export function verifySession(value: string | undefined | null, now: number = Date.now()): Session | null {
  if (!value) return null
  const parts = value.split('.')
  if (parts.length !== 2) return null
  const [body, sig] = parts
  const want = Buffer.from(mac(body))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (typeof p.xUserId !== 'string' || typeof p.handle !== 'string' || typeof p.iat !== 'number') return null
    if (now - p.iat > SESSION_MAX_AGE * 1000 || p.iat > now + 60_000) return null
    return { xUserId: p.xUserId, handle: p.handle }
  } catch {
    return null
  }
}

export const cookieOptions = () => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: SESSION_MAX_AGE,
})

export async function getSession(): Promise<Session | null> {
  const jar = await cookies()
  return verifySession(jar.get(SESSION_COOKIE)?.value)
}

/** Same-site relative paths only; anything else becomes the default. */
export function safeNext(next: string | null | undefined, fallback = '/claim'): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\') || /[\u0000-\u001f]/.test(next) || /%2f|%5c/i.test(next)) return fallback
  return next
}

/** Where a sign-in that didn't work leads: back to the page of an intro it began on, else to the home page. Both say so. */
export function signinFailedPath(next: string | null | undefined): string {
  const to = safeNext(next, '/')
  return /^\/(intro|intros|i\/[a-z2-7]{10})(\?|$)/.test(to) ? `${to}${to.includes('?') ? '&' : '?'}signin=failed` : '/?signin=failed'
}

/**
 * Insert or update on x_user_id. Never touches live, prices or payout. Stores the followers and verified flag X
 * reported. A placeholder an offer made (v7.3) becomes a signed-in row (placeholder false).
 */
export async function upsertCreatorFromX(u: XUserProfile): Promise<{ id: number }> {
  const lc = u.handle.toLowerCase()
  return sql.begin(async (tx) => {
    // The handle moved to this account: park the old holder so the unique index never blocks the rightful owner.
    await tx`
      update kit.creators set handle_lc = '~' || x_user_id
      where handle_lc = ${lc} and x_user_id <> ${u.id}`
    const [row] = await tx`
      insert into kit.creators (x_user_id, handle, handle_lc, name, avatar_url, bio, x_followers, x_verified, x_seen_at, placeholder)
      values (${u.id}, ${u.handle}, ${lc}, ${u.name}, ${u.avatarUrl}, ${u.bio}, ${u.followers}, ${u.verified}, now(), false)
      on conflict (x_user_id) do update set
        handle = excluded.handle, handle_lc = excluded.handle_lc, name = excluded.name,
        avatar_url = excluded.avatar_url, bio = excluded.bio,
        x_followers = excluded.x_followers, x_verified = excluded.x_verified, x_seen_at = now(), placeholder = false, updated_at = now()
      returning id`
    return { id: Number(row.id) }
  })
}

/** For pages: what Nav needs when someone is signed in. */
export async function getSignedInNav(): Promise<{ handle: string; avatarUrl: string | null; bookings?: boolean; unseen?: boolean; live?: boolean } | undefined> {
  const s = await getSession()
  if (!s) return undefined
  try {
    // bookings: they have any booking, as a founder or a creator (the nav then shows Bookings).
    // unseen: a notification they have not opened the bell for (Task 9).
    const [r] = await sql`
      select c.avatar_url, c.live, exists (select 1 from kit.bookings b where b.chain_id = ${currentChainId()} and (b.founder_id = c.id or b.creator_id = c.id)) as bookings,
        exists (select 1 from kit.notifications n where n.user_x_id = ${s.xUserId} and n.seen_at is null) as unseen
      from kit.creators c where c.x_user_id = ${s.xUserId}`
    return { handle: s.handle, avatarUrl: (r?.avatar_url as string | null) ?? null, bookings: r?.bookings === true, unseen: r?.unseen === true, live: r?.live === true }
  } catch (e) {
    console.error(`x signin: nav lookup ${e instanceof Error ? e.name + ': ' + e.message : 'failed'}`)
    return { handle: s.handle, avatarUrl: null }
  }
}
