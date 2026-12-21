'use server'

import { isAddress, type Address, type Hex } from 'viem'
import { getSession } from '../../lib/auth/session'
import { createBooking, submitSignature, usdcBalance, type Created } from '../../lib/booking/create'
import { chainConfig } from '../../lib/chain/config'
import { linkPreview } from '../../lib/link-preview'
import { makeLimiter } from '../../lib/rate-limit'

const SIGN_IN = 'Sign in again.'
const TOO_MANY = 'Too many tries. Wait a minute.'
const WRONG = 'Something went wrong. Try again.'
/** Bookings one person may start a minute. KIT_BOOK_PER_MINUTE overrides 10 (e2e only: the suite books as devtom often). */
const perMinute = Number(process.env.KIT_BOOK_PER_MINUTE)
const bookLimit = makeLimiter(Number.isInteger(perMinute) && perMinute > 0 ? perMinute : 10, 60_000)
const payLimit = makeLimiter(20, 60_000)
const previewLimit = makeLimiter(10, 60_000)
const balanceLimit = makeLimiter(20, 60_000)

/** Errors are logged by name only: never the session, the brief, the wallet or a raw RPC message. */
function logged(what: string, e: unknown) {
  console.error(`book: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
}

export async function bookAction(input: {
  handle: string
  format: string
  brief: string
  link?: string
  email?: string
}): Promise<(Created & { chainId: number }) | { error: string }> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!bookLimit(s.xUserId)) return { error: TOO_MANY }
  try {
    const r = await createBooking(s.xUserId, String(input?.handle ?? ''), String(input?.format ?? ''), String(input?.brief ?? ''), input?.link ? String(input.link) : undefined, input?.email ? String(input.email) : undefined)
    return 'error' in r ? r : { ...r, chainId: chainConfig().chainId }
  } catch (e) {
    logged('create', e)
    return { error: WRONG }
  }
}

export async function payAction(code: string, payer: string, signature: string): Promise<{ ok: true } | { error: string }> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!payLimit(s.xUserId)) return { error: TOO_MANY }
  try {
    return await submitSignature(String(code), s.xUserId, String(payer) as Address, String(signature) as Hex)
  } catch (e) {
    logged('pay', e)
    return { error: "The payment didn't go through. Try again in a minute." }
  }
}

/** Signed in only: it fetches a URL someone typed (see lib/link-preview.ts for the SSRF rules). */
export async function previewAction(url: string): Promise<{ title?: string; description?: string } | null> {
  const s = await getSession()
  if (!s || !previewLimit(s.xUserId)) return null
  try {
    return await linkPreview(String(url ?? ''))
  } catch {
    return null
  }
}

/** USDC on the booking chain, base units as a decimal string. Null when Base can't be read. */
export async function balanceAction(address: string): Promise<string | null> {
  const s = await getSession()
  if (!s || !balanceLimit(s.xUserId) || typeof address !== 'string' || !isAddress(address, { strict: false })) return null
  try {
    return (await usdcBalance(address as Address)).toString()
  } catch (e) {
    logged('balance', e)
    return null
  }
}
