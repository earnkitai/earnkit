'use server'

import { headers } from 'next/headers'
import { getSession } from '../../lib/auth/session'
import { savePerson, type PersonInput, type Refused, type Saved } from '../../lib/intros/people'
import { clientIp } from '../../lib/rate-limit'

/** Open to anyone; the rules and limits are in lib/intros/people.ts. confirm: they still have to press the link we mail them. */
export async function askForIntroAction(input: PersonInput): Promise<Saved | Refused> {
  try {
    const [s, h] = [await getSession(), await headers()]
    return await savePerson(input, { ip: clientIp(h), xUserId: s?.xUserId ?? null })
  } catch (e) {
    console.error(`intro: ask failed ${e instanceof Error ? e.name : 'unknown'}`)
    return { error: 'Something went wrong. Try again.' }
  }
}
