'use server'

import { revalidatePath } from 'next/cache'
import { getSession } from '../../lib/auth/session'
import { editCalls, setCallLink, setCallsOn, type CallProfileInput } from '../../lib/calls/profile'
import { payoutVia } from '../../lib/creator'
import { checkEmail, refreshFor, savePricesFor, setEmailBookingsFor, setEmailFor, setFormatsFor, setPayoutFor, setRequestRuleFor, setTopicsFor, setWontDoFor } from '../../lib/home'
import { TOO_MANY, payoutAllowed, resolvePayout } from '../../lib/payout'
import type { RequestRule } from '../../lib/request-rules'
import type { Format } from '../../lib/booking/machine'
import type { PriceInput } from '../../lib/prices'

type Out = { ok: true } | { error: string }
const EMAIL_AFTER_PAYOUT = "Payout saved. Email didn't save, try again."
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v))

/** Signed-in only; errors come back as a message, nothing is thrown to the client or logged with session data. */
async function run(what: string, f: (xUserId: string) => Promise<Out>): Promise<Out> {
  const session = await getSession()
  if (!session) return { error: 'Sign in again.' }
  try {
    const r = await f(session.xUserId)
    if ('ok' in r) revalidatePath('/home')
    return r
  } catch (e) {
    console.error(`home: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
    return { error: 'Something went wrong. Try again.' }
  }
}

export async function savePrices(p: PriceInput): Promise<Out> {
  return run('prices', (id) => savePricesFor(id, p))
}

export async function saveTopics(topics: string[]): Promise<Out> {
  return run('topics', (id) => setTopicsFor(id, Array.isArray(topics) ? topics.map(String) : []))
}

export async function saveRequestRule(rule: RequestRule): Promise<Out> {
  const r = rule ?? ({} as RequestRule)
  const clean: RequestRule = r.kind === 'min_followers' ? { kind: 'min_followers', min: num(r.min) } : (r as RequestRule)
  return run('rule', (id) => setRequestRuleFor(id, clean))
}

export async function saveWontDo(text: string): Promise<Out> {
  return run('wont do', (id) => setWontDoFor(id, String(text ?? '')))
}

export async function saveFormats(formats: Format[]): Promise<Out> {
  return run('formats', (id) => setFormatsFor(id, Array.isArray(formats) ? (formats.map(String) as Format[]) : []))
}

/** Their calls (v8.0). Every rule is in lib/calls/profile.ts. */
export async function saveCalls(input: CallProfileInput): Promise<Out> {
  return run('calls', (id) => editCalls(id, input))
}

export async function saveCallsOn(on: boolean): Promise<Out> {
  return run('calls on', (id) => setCallsOn(id, on === true))
}

export async function saveCallLink(link: string): Promise<Out> {
  return run('booking link', (id) => setCallLink(id, String(link ?? '')))
}

export async function saveEmail(email: string): Promise<Out> {
  return run('email', (id) => setEmailFor(id, String(email ?? '')))
}

/** The address on a form that promises to write: booking emails go on with it, and the form says so. */
export async function saveEmailOn(email: string): Promise<Out> {
  return run('email', (id) => setEmailFor(id, String(email ?? ''), { turnOn: true }))
}

export async function saveEmailBookings(on: boolean): Promise<Out> {
  return run('email on', (id) => setEmailBookingsFor(id, on === true))
}

export async function refreshNumbers(): Promise<Out> {
  return run('refresh', (id) => refreshFor(id))
}

/**
 * A basename or ENS name is resolved again here; nothing from the client is trusted. The optional email
 * from the email ask (Task 9) is checked first and saved with the address.
 */
export async function savePayout(input: string, via?: string, email?: string): Promise<Out> {
  return run('payout', async (id) => {
    const mail = typeof email === 'string' ? email.trim() : ''
    const bad = checkEmail(mail)
    if (bad) return { error: bad }
    if (!payoutAllowed(id)) return { error: TOO_MANY }
    const w = await resolvePayout(String(input ?? ''))
    if ('error' in w) return w
    const r = await setPayoutFor(id, w.address, w.name, payoutVia(via))
    if (!('ok' in r) || !mail) return r
    // The payout is saved either way; say so if only the email failed.
    try {
      const e = await setEmailFor(id, mail)
      if ('ok' in e) return e
    } catch (e) {
      console.error(`home: email with payout failed ${e instanceof Error ? e.name : 'unknown'}`)
    }
    revalidatePath('/home')
    return { error: EMAIL_AFTER_PAYOUT }
  })
}
