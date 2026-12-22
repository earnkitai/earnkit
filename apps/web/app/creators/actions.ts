'use server'

import { headers } from 'next/headers'
import { findOffer } from '../../lib/offer-target'
import { clientIp } from '../../lib/rate-limit'

/** The /creators box: "Who do you want posting about you?" Answers where to go, or the line to show under the field. */
export async function findOfferAction(handle: string): Promise<{ href: string } | { error: string }> {
  try {
    return await findOffer(typeof handle === 'string' ? handle.slice(0, 200) : '', clientIp(await headers()))
  } catch (e) {
    console.error(`find offer: ${e instanceof Error ? e.name : 'failed'}`)
    return { error: 'Something went wrong. Try again.' }
  }
}
