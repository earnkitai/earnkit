'use server'

import { revalidatePath } from 'next/cache'
import { getSession } from '../../lib/auth/session'
import { goLiveWithCalls, type CallProfileInput } from '../../lib/calls/profile'

/** The end of /calls/start. Every rule is in goLiveWithCalls. signIn: the session ran out, so sign in and come back. */
export async function goLiveCalls(input: CallProfileInput): Promise<{ ok: true } | { error: string; signIn?: true }> {
  const session = await getSession()
  if (!session) return { error: 'Sign in again.', signIn: true }
  try {
    const r = await goLiveWithCalls(session.xUserId, input)
    if ('ok' in r) revalidatePath('/home')
    return r
  } catch (e) {
    console.error(`calls: go live failed ${e instanceof Error ? e.name : 'unknown'}`)
    return { error: 'Something went wrong. Try again.' }
  }
}
