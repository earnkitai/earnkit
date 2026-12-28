'use server'

import { headers } from 'next/headers'
import { getSession } from '../../lib/auth/session'
import type { CallPerson } from '../../lib/calls/list'
import { findCallPeople, saveWant, type Asker } from '../../lib/calls/wants'
import { clientIp } from '../../lib/rate-limit'

/** The two things /people sends. Both are open to anyone; the limits (per address and per person) are in lib/calls/wants.ts. */

const WRONG = 'Something went wrong. Try again.'

async function asker(): Promise<Asker> {
  const [s, h] = [await getSession(), await headers()]
  return { ip: clientIp(h), xUserId: s?.xUserId ?? null }
}
function logged(what: string, e: unknown): { error: string } {
  console.error(`people: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
  return { error: WRONG }
}

/** A search someone sent, never one per key press: words nobody fits are saved. */
export async function findPeopleAction(input: { q: string; role: string | null }): Promise<{ people: CallPerson[]; instead?: CallPerson[] } | { error: string }> {
  try {
    const r = await findCallPeople({ q: String(input?.q ?? ''), role: typeof input?.role === 'string' ? input.role : undefined }, await asker())
    return 'error' in r ? r : { people: r.people, instead: r.instead }
  } catch (e) {
    return logged('search', e)
  }
}

export async function leaveEmailAction(input: { text: string; email: string }): Promise<{ ok: true } | { error: string }> {
  try {
    const email = String(input?.email ?? '').trim()
    if (!email) return { error: 'Add your email, so we can write.' }
    return await saveWant({ text: String(input?.text ?? ''), email }, await asker())
  } catch (e) {
    return logged('email', e)
  }
}
