'use server'

import { headers } from 'next/headers'
import { after } from 'next/server'
import { getSession } from '../../lib/auth/session'
import { sendNow } from '../../lib/intros/mail'
import { savePerson, type PersonInput, type Refused } from '../../lib/intros/people'
import { clientIp } from '../../lib/rate-limit'

/** Open to anyone; the rules and limits are in lib/intros/people.ts. confirm: they still have to type the code we mail them. */
export async function askForIntroAction(input: PersonInput): Promise<{ ok: true; confirm: boolean } | Refused> {
  try {
    const [s, h] = [await getSession(), await headers()]
    const r = await savePerson(input, { ip: clientIp(h), xUserId: s?.xUserId ?? null })
    if (!('error' in r) && r.confirm) after(() => sendNow())
    // waiting is for an HttpOnly cookie, never for the page (Task 4).
    return 'error' in r ? r : { ok: true, confirm: r.confirm }
  } catch (e) {
    console.error(`intro: ask failed ${e instanceof Error ? e.name : 'unknown'}`)
    return { error: 'Something went wrong. Try again.' }
  }
}
