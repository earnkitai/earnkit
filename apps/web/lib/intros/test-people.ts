import { newCode } from '../booking/code'
import { sql } from '../db'
import type { Field, Meet, Other } from '../intro-terms'
import { addressKey } from './links'

/** Test people and intros, written straight to the tables: only for lib/intros/*.test.ts. */
export type Seed = {
  x?: string | null; name?: string; kind?: Meet; meets?: Meet[]; builds?: Field; needs?: Field[]; other?: Other; email?: string
  site?: string; confirmed?: boolean; off?: boolean; at?: Date
}
let n = 0
export const stop = (email: string) => sql`insert into intro_addresses (address, stopped_at) values (${addressKey(email.toLowerCase())}, now()) on conflict (address) do update set stopped_at = now()`
/** A confirmed person who builds security, wants to meet developers and needs nothing, unless told otherwise. */
export async function seedPerson(o: Seed = {}): Promise<number> {
  n++
  const x = o.x === undefined ? `x-${n}` : o.x
  const email = o.email ?? `p${n}@example.com`
  const at = o.at ?? new Date(Date.UTC(2027, 0, 1) + n * 1000)
  const [r] = await sql`insert into intro_people (x_user_id, name, photo_url, handle, kind, meets, builds, needs, other, site, email, pending_email, created_at, updated_at)
    values (${x}, ${o.name ?? `Person ${n}`}, ${x ? `https://img.example/${n}.jpg` : null}, ${x ? `handle${n}` : null}, ${o.kind ?? 'founders'}, ${o.meets ?? ['developers']},
      ${o.builds ?? 'security'}, ${o.needs ?? []}, ${sql.json(o.other ?? {})}, ${o.site ?? `https://site${n}.example`}, ${o.confirmed === false ? null : email},
      ${o.confirmed === false ? email : null}, ${at}, ${at}) returning id`
  if (o.off) await stop(email)
  return Number(r.id)
}
/** Someone the person above would love to meet, and who needs what they build. */
export const seedNeeder = (o: Seed = {}) => seedPerson({ kind: 'developers', meets: ['shops'], builds: 'devtools', needs: ['security'], ...o })

export const OWNER = 'x-owner'
const D = 86_400_000
/** One intro in any state, with everything that state needs. at: when it got there (and every step before it). */
export async function seedIntro(founderId: number, personId: number, state: string, at: Date, o: { byHand?: boolean; need?: Field; why?: string } = {}): Promise<string> {
  const code = newCode()
  const paid = ['paid', 'introduced', 'met', 'refund_asked', 'refunding', 'refunded'].includes(state)
  const back = ['refund_asked', 'refunding', 'refunded'].includes(state)
  const said = paid || state === 'yes' || state === 'passed'
  const asked = said || state === 'asked' || state === 'no' || state === 'expired'
  await sql`insert into intros ${sql({
    code, founder_id: founderId, person_id: personId, by_hand: o.byHand === true, state, need: o.need ?? 'security', price_cents: 40_000, found_at: at,
    asked_at: asked ? at : null, answered_at: said || state === 'no' ? at : null, team: said ? 'small' : null, timing: said ? 'month' : null,
    paid_at: paid ? at : null, payment_id: paid ? `pay_${code}` : null, checkout_id: paid ? `cs_${code}` : null,
    introduced_at: ['introduced', 'met'].includes(state) ? at : null, met_at: state === 'met' ? at : null,
    refund_why: back ? (o.why ?? 'not_right') : null, refund_id: state === 'refunded' ? `re_${code}` : null, refunding_at: ['refunding', 'refunded'].includes(state) ? at : null,
  })}`
  return code
}
export const later = (at: Date, days: number, ms = 0) => new Date(at.getTime() + days * D + ms)
