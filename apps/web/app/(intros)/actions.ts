'use server'

import { refresh } from 'next/cache'
import { headers } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { after } from 'next/server'
import { BAD_CALL_LINK } from '../../lib/calls/profile'
import { SIGN_IN } from '../../lib/home'
import type { Field, Team, Timing } from '../../lib/intro-terms'
import { introsOn, type Asker } from '../../lib/intros/base'
import { askRefund, EMAILS_OFF, FOUNDER_EMAILS_OFF, introduce, NOT_FOUND, saidTheyMet, sayMet, sayNo, sayYes, type Moved } from '../../lib/intros/intro'
import { readLink } from '../../lib/intros/links'
import { keepLogo } from '../../lib/intros/logo'
import { sendNow } from '../../lib/intros/mail'
import { setMakes } from '../../lib/intros/makes'
import { confirmPayment, doRefund, passAndClose, settleReturn, startPayment } from '../../lib/intros/pay'
import { ALREADY_HERE, confirmAgain, confirmPerson, mySettings, savePerson, setNeeds, setShown, stopEmails, type PersonInput, type Refused } from '../../lib/intros/people'
import { arrived, asker, dropLinks, keepLink, keepWaiting, linkPath, lookAtLink, signedInAs, waiter } from '../../lib/intros/who'
import { actsPerMinute, clientIp, makeLimiter } from '../../lib/rate-limit'

/**
 * Everything the pages of an intro can do. Who may do what is decided in lib/intros, from the cookies of this browser (who.ts). Next
 * refuses a call from another site (it compares Origin with our host). Whatever moves an intro sends its emails after answering.
 */

/** fix: what helps, when the answer alone doesn't: their settings, signing in, or the box with the booking link. */
export type Failed = { error: string; fix?: 'settings' | 'sign_in' | 'link' }
export type Answer = { ok: true } | Failed

const WRONG = 'Something went wrong. Try again.'
const TOO_MANY = 'Too many tries. Wait a minute.'
/** What asks Stripe, or tries a code, by visitor. */
const limit = makeLimiter(actsPerMinute(), 60_000, 10_000, { evict: true })

async function safe<T>(what: string, run: () => Promise<T>): Promise<T | Failed> {
  try {
    return introsOn() ? await run() : { error: WRONG }
  } catch (e) {
    console.error(`intros: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
    return { error: WRONG }
  }
}
const FIX: Record<string, Failed['fix']> = { [EMAILS_OFF]: 'settings', [FOUNDER_EMAILS_OFF]: 'settings', [SIGN_IN]: 'sign_in', [ALREADY_HERE]: 'sign_in', [BAD_CALL_LINK]: 'link' }
const failed = (error: string): Failed => ({ error, fix: FIX[error] })
const answer = (r: object): Answer => ('error' in r ? failed(String(r.error)) : { ok: true })

/** One move of an intro. The page is drawn again with the answer, so what it shows is where the intro is. */
const move = (what: string, code: string, run: (who: Asker) => Promise<Moved>, then?: (now: Moved) => Promise<unknown>): Promise<Answer> =>
  safe(what, async () => {
    const r = await run(await asker(code))
    after(async () => {
      try {
        await then?.(r)
      } catch (e) {
        console.error(`intros: ${what} after failed ${e instanceof Error ? e.name : 'unknown'}`)
      }
      await sendNow()
    })
    refresh()
    return answer(r)
  })

// ---- whose link ----

/** "Continue as": the only way a link takes the place of somebody else. The link comes from the page that asked. */
export async function continueAs(form: FormData): Promise<void> {
  if (!introsOn()) notFound()
  const token = String(form.get('l') ?? '')
  const it = await lookAtLink(token)
  if (!it) redirect('/intros?link=old')
  await keepLink(token, it.link)
  redirect(linkPath(it.link, form.get('say')))
}
/** "Not you?" */
export async function notMe(): Promise<void> {
  if (!introsOn()) notFound()
  await dropLinks()
  redirect('/intros')
}

// ---- the form ----

/** Who they are here now, for "You're in." */
/** makes: what they confirmed. The draft comes later, from /intro/line, as it can take a while. */
export type Me = { name: string; makes: string | null; /** They may change that. */ own: boolean; shown: boolean; photo: boolean }
const meOf = async (who: Asker): Promise<Me> => {
  const s = await mySettings(who)
  return { name: s?.name ?? '', makes: s?.makes ?? null, own: s?.own === true, shown: s?.shown === true, photo: s?.photo === true }
}

/** withX: the page took them for signed in. If that ran out meanwhile, they sign in again and nothing is saved as someone else. */
export async function saveAnswers(input: PersonInput, withX: boolean): Promise<{ next: 'code' } | { next: 'in'; me: Me } | (Refused & Failed)> {
  return safe('ask', async () => {
    const who = await signedInAs()
    if (withX && !who.xUserId) return failed(SIGN_IN)
    const r = await savePerson(input, { ...who, ip: clientIp(await headers()) })
    if ('error' in r) return { ...r, ...failed(r.error) }
    if (!r.confirm) {
      // The form is theirs, so from here on they are too, whatever link was opened here.
      await dropLinks()
      after(() => keepLogo(who))
      return { next: 'in' as const, me: await meOf(who) }
    }
    await keepWaiting(r.waiting)
    after(() => sendNow())
    return { next: 'code' as const }
  })
}

export async function typeCode(code: string): Promise<{ ok: true; me: Me } | Failed> {
  return safe('code', async () => {
    if (!limit(`code:${clientIp(await headers())}`)) return { error: TOO_MANY }
    const by = await waiter()
    const r = await confirmPerson(by, code)
    if ('error' in r) return failed(r.error)
    await arrived(r.signIn)
    const who = { xUserId: by.xUserId, link: readLink(r.signIn) }
    after(() => keepLogo(who))
    return { ok: true as const, me: await meOf(who) }
  })
}

/** Where a new code goes: the address that waits, or their own one after "Stop these emails". */
const again = (by: () => Promise<Asker>, prove = false) =>
  safe('new code', async () => {
    const r = await confirmAgain({ ...(await by()), ip: clientIp(await headers()), prove })
    if ('error' in r) return failed(r.error)
    if (r.confirm) await keepWaiting(r.waiting)
    after(() => sendNow())
    return { ok: true as const }
  })
export async function newCode(): Promise<Answer> {
  return again(waiter)
}
export async function emailsOn(): Promise<Answer> {
  return again(asker)
}
/** To the address of whoever's link was opened here, so that its reader can show it is them. */
export async function proveMe(): Promise<Answer> {
  return again(asker, true)
}

// ---- settings ----

const setting = (what: string, run: (who: Asker) => Promise<object>, then?: (who: Asker) => Promise<unknown>): Promise<Answer> =>
  safe(what, async () => {
    const who = await asker()
    const r = await run(who)
    if (then && !('error' in r)) after(() => then(who))
    refresh()
    return answer(r)
  })
export async function saveNeeds(input: { needs: Field[]; other?: string }): Promise<Answer> {
  return setting('needs', (who) => setNeeds(who, input))
}
export async function saveMakes(line: string): Promise<Answer> {
  return setting('makes', (who) => setMakes(who, String(line)))
}
export async function showMe(on: boolean): Promise<Answer> {
  return setting('show', (who) => setShown(who, on === true), keepLogo)
}
export async function emailsOff(): Promise<Answer> {
  return setting('emails off', (who) => stopEmails(who))
}

// ---- the person ----

export async function yes(code: string, says: { team: Team; timing: Timing | null }): Promise<Answer> {
  return move('yes', code, (who) => sayYes(code, who, says))
}
export async function no(code: string): Promise<Answer> {
  return move('no', code, (who) => sayNo(code, who))
}

// ---- the founder ----

/** url: Stripe's own page. Without one there is nothing left to pay, and the page shows where the intro is. */
export async function pay(code: string): Promise<{ url: string } | Answer> {
  return safe('pay', async () => {
    if (!limit(`pay:${clientIp(await headers())}`)) return { error: TOO_MANY }
    const r = await startPayment(code, await asker(code))
    after(() => sendNow())
    if ('url' in r) return { url: r.url }
    refresh()
    return answer(r)
  })
}
/** Back from Stripe. paid: it counts, or the intro moved on in another way. */
export async function checkPayment(code: string): Promise<{ paid: boolean } | Failed> {
  return safe('check', async () => {
    if (!limit(`pay:${clientIp(await headers())}`)) return { error: TOO_MANY }
    const r = await confirmPayment(code, await asker(code))
    after(() => sendNow())
    // The links went while they paid: the page then says what to do (Returned).
    if ('error' in r && r.error === NOT_FOUND) refresh()
    return 'error' in r ? failed(r.error) : { paid: r.state !== 'yes' }
  })
}
/** Back from Stripe where we don't know them. Answers before looking, so neither the answer nor its time says whether there is such an intro. */
export async function cameBack(code: string): Promise<void> {
  if (!introsOn() || !limit(`pay:${clientIp(await headers())}`)) return
  after(async () => {
    try {
      // Stripe's answer can be a few seconds behind.
      for (let i = 0; i < 3 && (await settleReturn(code)); i++) await new Promise((r) => setTimeout(r, 2_000))
      await sendNow()
    } catch (e) {
      console.error(`intros: came back failed ${e instanceof Error ? e.name : 'unknown'}`)
    }
  })
}
export async function notThisTime(code: string): Promise<Answer> {
  return move('pass', code, (who) => passAndClose(code, who))
}
export async function introduceUs(code: string, bookingLink: string): Promise<Answer> {
  return move('introduce', code, (who) => introduce(code, who, bookingLink))
}
/** The answer is that the money is owed, which is stored. Asking Stripe for it takes a while, so that comes after. */
export async function moneyBack(code: string, why: 'not_right' | 'not_met'): Promise<Answer> {
  return move('refund', code, (who) => askRefund(code, who, why), async (r) => 'state' in r && r.state === 'refunding' && doRefund(code))
}
/** The person's answer, once the founder said it didn't happen. */
export async function theyMet(code: string, says: 'met' | 'not_met'): Promise<Answer> {
  return move('answer', code, (who) => saidTheyMet(code, who, says), async (r) => 'state' in r && r.state === 'refunding' && doRefund(code))
}
export async function weMet(code: string): Promise<Answer> {
  return move('met', code, (who) => sayMet(code, who))
}
