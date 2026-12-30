import { newCode } from '../booking/code'
import { sql } from '../db'
import type { Field, Meet, Other } from '../intro-terms'
import { oneAtATime, type Asker, type Tx } from './base'
import { ask } from './intro'
import { addressKey, readLink, signLink, type Link, type LinkKind } from './links'
import { pairByHand } from './match'
import { confirmToSend, lookOfRow } from './people'

/** Test people and intros, written straight to the tables: only for lib/intros/*.test.ts. */
export type Seed = {
  x?: string | null; name?: string; kind?: Meet; meets?: Meet[]; builds?: Field; needs?: Field[]; other?: Other; email?: string
  site?: string; confirmed?: boolean; off?: boolean; at?: Date
}
let n = 0
export const stop = (email: string) => sql`insert into intro_addresses (address, stopped_at) values (${addressKey(email)}, now()) on conflict (address) do update set stopped_at = now()`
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
/** This person as the owner's page shows them now. */
export async function lookNow(id: number): Promise<string> {
  const [f] = Number.isSafeInteger(id) ? await sql`select * from intro_people where id = ${id}` : []
  return f ? lookOfRow(f) : ''
}
export const approveNow = async (id: number) => { await sql`update intro_people set approved = ${await lookNow(id)}, look_again = false where id = ${id}` }
/** The owner looks, and then lets them be asked, or pairs them. */
export async function lookAndAsk(code: string, who: Asker, now: Date) {
  const [i] = await sql`select founder_id from intros where code = ${code}`
  return ask(code, who, i ? await lookNow(Number(i.founder_id)) : '', now)
}
export const lookAndPair = async (who: Asker, f: number, p: number, now: Date) => pairByHand(who, f, p, await lookNow(f), now)
/** One intro in any state, with everything that state needs, also the owner's approval of the founder once someone was asked. at: when it got there (and every step before it). */
export async function seedIntro(founderId: number, personId: number, state: string, at: Date, o: { byHand?: boolean; need?: Field | null; why?: string; address?: string; card?: string; checkout?: string; by?: 'person' | 'owner' } = {}): Promise<string> {
  const code = newCode()
  const paid = ['paid', 'introduced', 'met', 'refund_asked', 'refunding', 'refunded'].includes(state)
  const back = ['refund_asked', 'refunding', 'refunded'].includes(state)
  const said = paid || state === 'yes' || state === 'passed'
  const asked = said || state === 'asked' || state === 'no' || state === 'expired'
  await sql`insert into intros ${sql({
    code, founder_id: founderId, person_id: personId, by_hand: o.byHand === true, state, need: o.need === undefined ? 'security' : o.need, price_cents: 40_000, found_at: at,
    kind: said ? 'developers' : null, founder_address: paid ? addressKey(o.address ?? `founder-${founderId}@example.com`) : null, card_fingerprint: o.card ?? null,
    asked_at: asked ? at : null, answered_at: said || state === 'no' ? at : null, team: said ? 'small' : null, timing: said ? 'month' : null,
    paid_at: paid ? at : null, payment_id: paid ? `pay_${code}` : null, checkout_id: o.checkout ?? (paid ? `cs_${code}` : null),
    introduced_at: ['introduced', 'met'].includes(state) ? at : null, met_at: state === 'met' ? at : null,
    refund_why: back ? (o.why ?? 'not_right') : null, refund_by: state === 'refund_asked' ? (o.by ?? 'owner') : null, person_asked_at: o.by === 'person' ? at : null, refund_asked_at: state === 'refund_asked' ? at : null, refund_id: state === 'refunded' ? `re_${code}` : null, refunding_at: ['refunding', 'refunded'].includes(state) ? at : null,
  })}`
  if (asked) await approveNow(founderId)
  return code
}
export const later = (at: Date, days: number, ms = 0) => new Date(at.getTime() + days * D + ms)

/** The link we would give this person now. A waiting one is for the address that waits. */
export async function linkTo(kind: Exclude<LinkKind, 'intro'>, personId: number): Promise<Link>
export async function linkTo(kind: 'intro', personId: number, code: string): Promise<Link>
export async function linkTo(kind: LinkKind, personId: number, code = ''): Promise<Link> {
  const [p] = await sql`select email, pending_email from intro_people where id = ${personId}`
  const email = kind === 'waiting' ? (p.pending_email ?? p.email) : (p.email ?? p.pending_email)
  return readLink(signLink({ kind, personId, email, code }))!
}
/** The emails that are due, as "kind:code", oldest first. */
export const dueEmails = async (): Promise<string[]> => (await sql`select dedupe_key from intro_emails where kind <> 'confirm' order by created_at, dedupe_key`).map((r) => r.dedupe_key)

/** The code in the newest email to this row, as Task 3 would send it now. */
export async function codeIn(personId: number, now: Date): Promise<string> {
  const [e] = await sql`select dedupe_key from intro_emails e join intro_people p on p.code_nonce = e.nonce where e.person_id = ${personId}`
  const sent = e && (await confirmToSend(e.dedupe_key, now))
  if (!sent) throw new Error('no code is due for this row')
  return sent.code
}

/**
 * Runs act while this test holds a lock, and lets go once inside has changed what act is about to read. Fails when act does
 * not wait: no timing, act is seen waiting before inside runs.
 */
export async function whileHeld<T>(hold: 'people' | 'refund' | ((tx: Tx) => Promise<unknown>), act: () => Promise<T>, inside: (tx: Tx) => Promise<unknown> = async () => {}): Promise<T> {
  let running!: Promise<T>
  await sql.begin(async (t) => {
    const tx = t as unknown as Tx
    await (typeof hold === 'string' ? oneAtATime(tx, hold) : hold(tx))
    let done = false
    running = act()
    running.then(() => (done = true), () => (done = true))
    for (;;) {
      if (done) throw new Error('it did not wait')
      if ((await tx`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`).length) break
      await new Promise((r) => setTimeout(r, 5))
    }
    await inside(tx)
  })
  return running
}
