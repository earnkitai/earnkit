import { isOwner } from '../booking/admin'
import { now as clockNow } from '../clock'
import { sql } from '../db'
import type { Field, Meet, Other, Team, Timing } from '../intro-terms'
import type { Asker, RefundWhy } from './base'
import { COLUMNS, isCode, isFounder, isPerson, maySayMet, overdue, toIntro, type IntroRow, type IntroState, type Met } from './intro'
import { toLogo, type Logo } from './logo'
import type { MoneyBack } from './money-back'
import { approvedLook, personIdOf, stoppedOf } from './people'

/**
 * What each side may see of an intro (v8.1). A page gets one of these and nothing else, so what is not in here cannot leak: every
 * field is picked by hand, never spread from a row.
 *
 * The founder pays to learn who it is. Before that they see the kind of person, team size, need and timing, all picks from our
 * own lists. The person's own words are left out too: a few words can name a company. While we wait for an answer they see the
 * kind of person only, and when there is none, or it is no, nothing says which.
 */

/** Someone as the other side sees them once they may. */
export type Face = { name: string; photoUrl: string | null; handle: string | null; site: string; /** Their company's, at /i/<code>/logo. */ logo: boolean }

export type FounderView =
  | { side: 'founder'; code: string; state: 'waiting'; kind: Meet }
  /** no, too late, or passed: only that. */
  | { side: 'founder'; code: string; state: 'over' }
  | {
      side: 'founder'
      code: string
      state: 'yes' | 'paid' | 'introduced' | 'met' | 'refund_asked' | 'refunding' | 'refunded'
      kind: Meet
      /** Null when the person never said it (paired by hand): then nothing may say they need it. */
      need: Field | null
      team: Team
      /** Null with need: nobody asked them. */
      timing: Timing | null
      priceCents: number
      refundWhy: RefundWhy | null
      /** We are asking the person whether they met. */
      checking: boolean
      moneyBack: MoneyBack | null
      bookingLink: string | null
      /** Paid, but the person stopped our emails since: offer the money back, not the introduction. */
      unreachable: boolean
      /** They can still pay, and a payment they made before could not be used and goes back. */
      paymentReturned: boolean
      /** Null until they paid, and again once the money goes back. */
      person: Face | null
    }
  /** Money that came after the intro had ended. */
  | { side: 'founder'; code: string; state: 'refunding' | 'refunded'; refundWhy: 'late'; moneyBack: MoneyBack | null; priceCents: number }
export type PersonView = {
  side: 'person'
  code: string
  /** yes: also while the founder pays; they are not told about money. over: too late, or the founder let it go. did_you_meet: we ask them, for 3 days. told: they said. */
  state: 'asked' | 'yes' | 'no' | 'introduced' | 'over' | 'did_you_meet' | 'told'
  /** What they told us they need and the founder builds. Null when they never said it. */
  need: Field | null
  /** What the founder builds, and in their own words where they gave them. */
  builds: Field
  buildsWords: string | null
  /** One line about what they make, which they confirmed. Says more than builds. */
  makes: string | null
  founderKind: Meet
  founder: Face
  bookingLink: string | null
}
/** All of someone, which only the owner sees. */
export type Side = Face & { id: number; kind: Meet; meets: Meet[]; builds: Field; needs: Field[]; other: Other; email: string; makes: string | null }
export type OwnerView = {
  side: 'owner'
  code: string
  state: IntroState
  byHand: boolean
  need: Field | null
  team: Team | null
  timing: Timing | null
  priceCents: number
  refundWhy: RefundWhy | null
  refundBy: 'person' | 'owner' | null
  personAsked: boolean
  personSays: Met | null
  founder: Side
  person: Side
}

type Row = Record<string, any>
const PERSON_STATE: Record<IntroState, PersonView['state'] | null> = {
  // Nobody has been asked, so there is nothing to tell.
  found: null, dropped: 'over',
  asked: 'asked', yes: 'yes', paid: 'yes', introduced: 'introduced', met: 'introduced', no: 'no', expired: 'over', passed: 'over',
  refund_asked: 'over', refunding: 'over', refunded: 'over',
}
/** While we hold the founder's money for this meeting. */
const REVEALED: IntroState[] = ['paid', 'introduced', 'met', 'refund_asked']

const face = (p: Row): Face => ({ name: p.name, photoUrl: p.photo_url ?? null, handle: p.handle ?? null, site: p.site, logo: p.has_logo === true })
export const side = (p: Row): Side => ({ ...face(p), id: p.id, kind: p.kind, meets: p.meets, builds: p.builds, needs: p.needs, other: p.other, email: p.email, makes: p.makes ?? null })

function moneyBack(i: IntroRow): MoneyBack | null {
  if (i.state === 'refunding') return i.ownerWhy ? 'delayed' : 'on_its_way'
  if (i.state !== 'refunded') return null
  // Closed by hand: a refund we mailed about may have failed since, so never say the card.
  return !i.byHandWhy ? 'card' : i.byHandWhy === 'disputed' ? 'bank' : 'another_way'
}
function founderView(i: IntroRow, { person, returned }: Row, stopped: Set<string>): FounderView | null {
  const it = { side: 'founder', code: i.code } as const
  switch (i.state) {
    case 'found': return null
    // Dropped before anyone was asked was never the founder's to know.
    case 'dropped': return i.answeredAt ? { ...it, state: 'over' } : null
    case 'asked': return { ...it, state: 'waiting', kind: person.kind }
    case 'no': case 'expired': case 'passed': return { ...it, state: 'over' }
  }
  if ((i.state === 'refunding' || i.state === 'refunded') && i.refundWhy === 'late') return { ...it, state: i.state, refundWhy: 'late', moneyBack: moneyBack(i), priceCents: i.priceCents }
  return {
    ...it, state: i.state, kind: i.kind!, need: i.need, team: i.team!, timing: i.need ? i.timing : null, priceCents: i.priceCents, refundWhy: i.refundWhy, checking: i.refundBy === 'person', moneyBack: moneyBack(i), bookingLink: i.bookingLink,
    unreachable: i.state === 'paid' && stopped.has(i.personEmail.toLowerCase()), paymentReturned: i.state === 'yes' && returned, person: REVEALED.includes(i.state) ? face(person) : null,
  }
}
function personView(i: IntroRow, founder: Row, now: Date): PersonView | null {
  const state = !i.askedAt ? null : i.personSays ? 'told' : maySayMet(i, now) ? 'did_you_meet' : PERSON_STATE[i.state]
  // As the owner approved them, whatever they changed since.
  const look = approvedLook(founder)
  if (!state || !look) return null
  return {
    side: 'person', code: i.code, state, need: i.need, builds: look.builds, buildsWords: look.words, makes: look.makes, founderKind: look.kind,
    // The logo we have is that of the website they have now.
    founder: { name: look.name, photoUrl: look.photoUrl, handle: look.handle, site: look.site, logo: founder.has_logo === true && look.site === founder.site },
    bookingLink: state === 'introduced' ? i.bookingLink : null,
  }
}
const ownerView = (i: IntroRow, founder: Row, person: Row): OwnerView => ({
  side: 'owner', code: i.code, state: i.state, byHand: i.byHand, need: i.need, team: i.team, timing: i.timing, priceCents: i.priceCents, refundWhy: i.refundWhy, refundBy: i.refundBy, personAsked: i.personAskedAt !== null, personSays: i.personSays,
  founder: side(founder), person: side(person),
})

export const someone = (t: 'f' | 'p') =>
  `jsonb_build_object(${['id', 'name', 'photo_url', 'handle', 'site', 'kind', 'meets', 'builds', 'needs', 'other', 'email', 'makes', 'approved'].map((c) => `'${c}', ${t}.${c}`).join(', ')}, 'has_logo', ${t}.logo is not null)`
const PAIR = `select ${COLUMNS}, ${someone('f')} as founder, ${someone('p')} as person, exists (select 1 from intro_returns b where b.intro_id = i.id) as returned
  from intros i join intro_people f on f.id = i.founder_id join intro_people p on p.id = i.person_id`

/** The row as it stands now: one whose time is over shows so, also before the sweep has ended it. */
const read = (r: Row, now: Date): IntroRow => {
  const i = toIntro(r)
  return overdue(i, now) ? { ...i, state: 'expired' } : i
}

/** One intro for whoever is asking. Null for anyone else, for an unknown code, and for a side that has nothing to see yet. */
export async function viewIntro(code: string, who: Asker, now: Date = clockNow()): Promise<FounderView | PersonView | OwnerView | null> {
  if (!isCode(code)) return null
  const [r] = await sql`${sql.unsafe(PAIR)} where i.code = ${code}`
  if (!r) return null
  const i = read(r, now)
  // The founder first: whatever else someone is, before paying they see the founder's side.
  if (isFounder(who, i)) return founderView(i, r, await stoppedOf([i.personEmail]))
  if (isPerson(who, i)) return personView(i, r.founder, now)
  return isOwner(who.xUserId) ? ownerView(i, r.founder, r.person) : null
}

/**
 * The page of one intro. A link opened in this browser decides, but where it has nothing to see the owner still looks, as xUserId. Only ever the
 * owner's view: what is another account's own is not mixed into the pages of whoever's link it is.
 */
export async function viewOrLook(code: string, who: Asker, xUserId: string | null | undefined, now: Date = clockNow()): Promise<FounderView | PersonView | OwnerView | null> {
  const v = await viewIntro(code, who, now)
  if (v || !isOwner(xUserId)) return v
  const look = await viewIntro(code, { xUserId }, now)
  return look?.side === 'owner' ? look : null
}

/** Every intro in this state, oldest first, for the owner's page (desk.ts). */
export async function introsForOwner(who: Asker, state: IntroState): Promise<OwnerView[]> {
  if (!isOwner(who.xUserId)) return []
  const rows = await sql`${sql.unsafe(PAIR)} where i.state = ${state} order by i.id limit 100`
  return rows.map((r) => ownerView(toIntro(r), r.founder, r.person))
}

/** The logo of the other side's company, for whoever sees their face now. */
export async function logoOfOther(code: string, who: Asker, now: Date = clockNow()): Promise<Logo | null> {
  const v = await viewIntro(code, who, now)
  const other = v?.side === 'founder' && 'person' in v && v.person?.logo ? 'person' : v?.side === 'person' && v.founder.logo ? 'founder' : null
  if (!other) return null
  const [r] = await sql`select logo, logo_type from intro_people p join intros i on p.id = ${other === 'person' ? sql`i.person_id` : sql`i.founder_id`} where i.code = ${code}`
  return toLogo(r)
}

/**
 * Everything of one person, newest first, for /intros. An intro link is for one intro, so it opens no list. What a founder has
 * nothing left to do with (over) is not in it: an answer that never came, or was no, simply disappears.
 */
export async function myIntros(who: Asker, now: Date = clockNow()): Promise<(FounderView | PersonView)[]> {
  const id = await personIdOf(who, ['person', 'typed'])
  if (!id) return []
  const rows = await sql`${sql.unsafe(PAIR)} where i.founder_id = ${id} or i.person_id = ${id} order by i.id desc limit 100`
  const stopped = await stoppedOf(rows.map((r) => r.person_email))
  return rows
    .map((r) => {
      const i = read(r, now)
      return i.founderId === id ? founderView(i, r, stopped) : personView(i, r.founder, now)
    })
    .filter((v) => v !== null)
    .filter((v) => v.side === 'person' || v.state !== 'over')
}
