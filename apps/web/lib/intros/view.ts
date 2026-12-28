import { isOwner } from '../booking/admin'
import { now as clockNow } from '../clock'
import { sql } from '../db'
import type { Field, Meet, Other, Team, Timing } from '../intro-terms'
import type { Asker } from './base'
import { isCode, isFounder, isPerson, overdue, toIntro, type IntroRow, type IntroState } from './intro'
import { personIdOf } from './people'

/**
 * What each side may see of an intro (v8.1). A page gets one of these and nothing else, so what is not in here cannot leak: every
 * field is picked by hand, never spread from a row.
 *
 * The founder pays to learn who it is. Before that they see the kind of person, team size, need and timing, all picks from our
 * own lists. The person's own words are left out too: a few words can name a company.
 */

/** Someone as the other side sees them once they may. */
export type Face = { name: string; photoUrl: string | null; handle: string | null; site: string }

export type FounderView = {
  side: 'founder'
  code: string
  /** waiting: we asked, no answer yet. over: no, too late, or passed. */
  state: 'waiting' | 'yes' | 'paid' | 'introduced' | 'met' | 'refund_asked' | 'refunding' | 'refunded' | 'over'
  kind: Meet
  need: Field
  team: Team | null
  timing: Timing | null
  priceCents: number
  refundWhy: IntroRow['refundWhy']
  bookingLink: string | null
  /** Null until they paid, and again once the money goes back. */
  person: Face | null
}
export type PersonView = {
  side: 'person'
  code: string
  /** yes: also while the founder pays; they are not told about money. over: too late, or the founder let it go. */
  state: 'asked' | 'yes' | 'no' | 'introduced' | 'over'
  /** What they need and the founder builds; builds: in the founder's own words, where they gave them. */
  need: Field
  builds: string | null
  founder: Face
  bookingLink: string | null
}
type Side = Face & { id: number; kind: Meet; builds: Field; needs: Field[]; other: Other; email: string }
export type OwnerView = {
  side: 'owner'
  code: string
  state: IntroState
  byHand: boolean
  need: Field
  team: Team | null
  timing: Timing | null
  priceCents: number
  refundWhy: IntroRow['refundWhy']
  founder: Side
  person: Side
}

type Row = Record<string, any>
const FOUNDER_STATE: Record<IntroState, FounderView['state'] | null> = {
  // Nobody has been asked, so there is nothing to tell.
  found: null, dropped: null,
  asked: 'waiting', yes: 'yes', paid: 'paid', introduced: 'introduced', met: 'met', no: 'over', expired: 'over', passed: 'over',
  refund_asked: 'refund_asked', refunding: 'refunding', refunded: 'refunded',
}
const PERSON_STATE: Record<IntroState, PersonView['state'] | null> = {
  found: null, dropped: null,
  asked: 'asked', yes: 'yes', paid: 'yes', introduced: 'introduced', met: 'introduced', no: 'no', expired: 'over', passed: 'over',
  refund_asked: 'over', refunding: 'over', refunded: 'over',
}
/** While we hold the founder's money for this meeting. A payment that came too late never gets here. */
const REVEALED: IntroState[] = ['paid', 'introduced', 'met', 'refund_asked']

const face = (p: Row): Face => ({ name: p.name, photoUrl: p.photo_url ?? null, handle: p.handle ?? null, site: p.site })
const side = (p: Row): Side => ({ ...face(p), id: Number(p.id), kind: p.kind, builds: p.builds, needs: p.needs, other: p.other, email: p.email })

function founderView(i: IntroRow, person: Row): FounderView | null {
  const state = FOUNDER_STATE[i.state]
  if (!state) return null
  return {
    side: 'founder', code: i.code, state, kind: person.kind, need: i.need, team: i.team, timing: i.timing, priceCents: i.priceCents,
    refundWhy: i.refundWhy, bookingLink: i.bookingLink, person: REVEALED.includes(i.state) ? face(person) : null,
  }
}
function personView(i: IntroRow, founder: Row): PersonView | null {
  const state = PERSON_STATE[i.state]
  if (!state) return null
  return { side: 'person', code: i.code, state, need: i.need, builds: founder.other?.builds ?? null, founder: face(founder), bookingLink: state === 'introduced' ? i.bookingLink : null }
}
const ownerView = (i: IntroRow, founder: Row, person: Row): OwnerView => ({
  side: 'owner', code: i.code, state: i.state, byHand: i.byHand, need: i.need, team: i.team, timing: i.timing, priceCents: i.priceCents, refundWhy: i.refundWhy,
  founder: side(founder), person: side(person),
})

const pair = () => sql`select i.*, f.x_user_id as founder_x, p.x_user_id as person_x,
    to_jsonb(f) - 'logo' as founder, to_jsonb(p) - 'logo' as person
  from intros i join intro_people f on f.id = i.founder_id join intro_people p on p.id = i.person_id`

/** The row as it stands now: one whose time is over shows so, also before the sweep has ended it. */
const read = (r: Row, now: Date): IntroRow => {
  const i = toIntro(r)
  return overdue(i, now) ? { ...i, state: 'expired' } : i
}

/** One intro for whoever is asking. Null for anyone else, for an unknown code, and for a side that has nothing to see yet. */
export async function viewIntro(code: string, who: Asker, now: Date = clockNow()): Promise<FounderView | PersonView | OwnerView | null> {
  if (!isCode(code)) return null
  const [r] = await sql`${pair()} where i.code = ${code}`
  if (!r) return null
  const i = read(r, now)
  // The founder first: whatever else someone is, before paying they see the founder's side.
  if (isFounder(who, i)) return founderView(i, r.person)
  if (isPerson(who, i)) return personView(i, r.founder)
  return isOwner(who.xUserId) ? ownerView(i, r.founder, r.person) : null
}

/** Everything of one person, newest first, for /intros. An intro link is for one intro, so it opens no list. */
export async function myIntros(who: Asker, now: Date = clockNow()): Promise<(FounderView | PersonView)[]> {
  const id = await personIdOf(who, ['person'])
  if (!id) return []
  const rows = await sql`${pair()} where i.founder_id = ${id} or i.person_id = ${id} order by i.id desc limit 100`
  return rows
    .map((r) => {
      const i = read(r, now)
      return i.founderId === id ? founderView(i, r.person) : personView(i, r.founder)
    })
    .filter((v) => v !== null)
}
