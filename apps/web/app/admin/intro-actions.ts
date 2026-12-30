'use server'

import { refresh } from 'next/cache'
import { headers } from 'next/headers'
import { after } from 'next/server'
import { getSession } from '../../lib/auth/session'
import { isOwner, NOT_YOU } from '../../lib/booking/admin'
import { introsOn, type Asker } from '../../lib/intros/base'
import { approveRefund, ask, drop } from '../../lib/intros/intro'
import { sendAgain, sendNow } from '../../lib/intros/mail'
import { pairByHand, turnAway } from '../../lib/intros/match'
import { doRefund, settleByHand } from '../../lib/intros/pay'
import { startEmails } from '../../lib/intros/people'
import { decideShown } from '../../lib/intros/shown'
import { askSuggested, skipSuggested } from '../../lib/intros/suggest'
import { makeLimiter } from '../../lib/rate-limit'

/**
 * The owner's buttons for intros on /admin. Each asks again who it is (KIT_OWNER_X_IDS) and where the tap comes from; lib/intros asks a third
 * time, and refuses what has moved on since the page was drawn. said: what happened, in a sentence.
 */
export type Done = { said: string } | { error: string }
const WRONG = 'Something went wrong. Try again.'
const limit = makeLimiter(60, 60_000)

/** Next compares these two as well, but lets a call without an Origin pass. */
async function fromHere(): Promise<boolean> {
  const h = await headers()
  const host = h.get('x-forwarded-host') ?? h.get('host')
  try {
    return !!host && new URL(h.get('origin') ?? '').host === host
  } catch {
    return false
  }
}

async function owned(what: string, run: (who: Asker) => Promise<Done>): Promise<Done> {
  try {
    const s = await getSession()
    if (!introsOn() || !s || !isOwner(s.xUserId) || !(await fromHere())) return { error: NOT_YOU }
    if (!limit(s.xUserId)) return { error: 'Too many taps. Wait a minute.' }
    const r = await run({ xUserId: s.xUserId })
    after(() => sendNow())
    refresh()
    return r
  } catch (e) {
    console.error(`admin: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
    return { error: WRONG }
  }
}
const say = (r: object, said: string): Done => ('error' in r ? { error: String(r.error) } : { said })

/** look: the founder as the page showed them (lookOf). */
export async function askThem(code: string, look: string): Promise<Done> {
  return owned('ask', async (who) => {
    const r = await ask(String(code), who, String(look))
    // It no longer fitted, so asking ended it.
    if ('state' in r && r.state !== 'asked') return { error: 'This no longer fits, so we dropped it. Nobody was asked.' }
    return say(r, 'Asked. We’re emailing them now.')
  })
}
/** A suggestion: paired and asked with one yes. look: as above. */
export async function askSuggestion(id: number, look: string): Promise<Done> {
  return owned('ask suggested', async (who) => say(await askSuggested(who, Number(id), String(look)), 'Asked. We’re emailing them now.'))
}
export async function skipSuggestion(id: number): Promise<Done> {
  return owned('skip', async (who) => say(await skipSuggested(who, Number(id)), 'Skipped. We won’t suggest these two again.'))
}
export async function notAFit(code: string): Promise<Done> {
  return owned('drop', async (who) => say(await drop(String(code), who), 'Dropped. Neither of them hears of it.'))
}
export async function giveBack(code: string): Promise<Done> {
  return owned('refund', async (who) => {
    const r = await approveRefund(String(code), who)
    if ('error' in r) return { error: r.error }
    const now = await doRefund(String(code))
    return { said: 'state' in now && now.state === 'refunded' ? 'All of it is on its way back to their card.' : 'Approved. Stripe hasn’t finished yet, and we keep trying every hour.' }
  })
}
export async function closeByHand(what: { code: string } | { paymentId: string }): Promise<Done> {
  return owned('by hand', async (who) => {
    const it = what && 'paymentId' in what ? { paymentId: String(what.paymentId) } : { code: String(what?.code) }
    return say(await settleByHand(it, who), 'Closed. Nobody gets an email about it.')
  })
}
export async function sendOnceMore(key: string): Promise<Done> {
  return owned('send again', async (who) => say(await sendAgain(String(key), who), 'We’re sending it now.'))
}
export async function pairThem(founderId: number, personId: number, look: string): Promise<Done> {
  return owned('pair', async (who) => {
    const r = await pairByHand(who, Number(founderId), Number(personId), String(look))
    return say(r, 'Paired. It waits above for your yes, and nobody was asked yet.')
  })
}
export async function turnThemAway(personId: number, away: boolean): Promise<Done> {
  return owned('turn away', async (who) => say(await turnAway(who, Number(personId), away === true), away === true ? 'No new intros for them. They weren’t told.' : 'They can get intros again.'))
}
/** look: as the page showed them (shown.ts). */
export async function showThem(personId: number, look: string, yes: boolean): Promise<Done> {
  return owned('show', async (who) => say(await decideShown(who, Number(personId), String(look), yes === true), yes === true ? 'They can be on the home page now.' : 'Not shown. You’ll see them here again if they change something.'))
}
export async function emailsBackOn(personId: number): Promise<Done> {
  return owned('emails on', async (who) => say(await startEmails(who, Number(personId)), 'Our emails to them are on again.'))
}
