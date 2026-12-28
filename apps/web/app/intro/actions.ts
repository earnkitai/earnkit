'use server'

import { headers } from 'next/headers'
import { getSession } from '../../lib/auth/session'
import { askForIntro, type IntroInput } from '../../lib/intros'
import { clientIp } from '../../lib/rate-limit'

/** Open to anyone; the rules and limits are in lib/intros.ts. */
export async function askForIntroAction(input: IntroInput): Promise<Awaited<ReturnType<typeof askForIntro>>> {
  try {
    const [s, h] = [await getSession(), await headers()]
    return await askForIntro(input, { ip: clientIp(h), xUserId: s?.xUserId ?? null })
  } catch (e) {
    console.error(`intro: ask failed ${e instanceof Error ? e.name : 'unknown'}`)
    return { error: 'Something went wrong. Try again.' }
  }
}
