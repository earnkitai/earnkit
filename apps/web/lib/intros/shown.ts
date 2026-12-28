import type { TowerPerson } from '../../app/ui/front/Flight'
import { isOwner, NOT_YOU } from '../booking/admin'
import { sql } from '../db'
import { hostOf, KIND_LABEL, type Meet } from '../intro-terms'
import type { Asker, Tx } from './base'
import { toLogo, type Logo } from './logo'

/**
 * The people on the towers of the home page: who turned "Show me on EarnKit" on, has a confirmed address and a photo, and whom the owner said
 * yes to exactly as they look there. That yes is not the one for matches (approved in people.ts). Every field is picked by hand, and none says
 * what they need, build or look for. Nothing here may depend on their intros: a face that comes or goes with one would say who it is about.
 */

/** As many as the city has places for (lib/front/flight.ts). */
const PLACES = 4
/** The home page never waits longer than this for them. */
const PATIENCE_MS = 1_000

const wants = () => sql`shown and email is not null and photo_url is not null and turned_away_at is null`
/** Everything of them that is shown, as it is now. The owner's yes holds for this text, so any change of it takes them away. The logo comes from
 * their own website, so a weak hash would let them swap it after the yes. */
const look = () => sql`jsonb_build_object('name', name, 'photo', photo_url, 'kind', kind, 'site', site, 'logo', encode(sha256(logo), 'hex'))::text`
const isShown = () => sql`${wants()} and front_ok and front_look = ${look()}`

const roleOf = (kind: Meet) => (kind === 'other' ? '' : KIND_LABEL[kind])

/** Others each time, when there are more than places. Nobody when the database has trouble. */
export async function shownPeople(): Promise<TowerPerson[]> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<[]>((r) => { timer = setTimeout(() => r([]), PATIENCE_MS) })
  const read = sql`select id, name, photo_url, kind, site, logo is not null as has_logo from intro_people where ${isShown()} order by random() limit ${PLACES}`.then(
    (rows) => rows.map((r) => ({ name: r.name, photo: r.photo_url, role: roleOf(r.kind), company: hostOf(r.site), logo: r.has_logo ? `/intro/logo/${r.id}` : undefined })),
    (e) => {
      console.error(`intros: shown failed ${e instanceof Error ? e.name : 'unknown'}`)
      return []
    },
  )
  return Promise.race([read, late]).finally(() => clearTimeout(timer))
}

/** The logo of someone who is shown right now; nobody else's is public. */
export async function shownLogo(id: number): Promise<Logo | null> {
  const [r] = await sql`select logo, logo_type from intro_people where id = ${id} and ${isShown()}`
  return toLogo(r)
}

// ---- the owner ----

/** Someone who asked to be shown, as they would be. look: goes along with the owner's answer. */
export type Asks = { id: number; name: string; photo: string; role: string; company: string; site: string; logo: boolean; look: string; /** Someone is choosing whether to meet them right now, and could guess who it is once they are shown. */ guess: boolean }
/** Those the owner has not decided about as they look now, longest here first. */
export async function askToBeShown(db: Tx | typeof sql = sql): Promise<Asks[]> {
  const rows = await db`select id, name, photo_url, kind, site, logo is not null as has_logo, ${look()} as look,
      exists (select 1 from intros i where i.person_id = intro_people.id and i.state in ('asked', 'yes')) as guess from intro_people where ${wants()} and front_look is distinct from ${look()} order by id limit 100`
  return rows.map((r) => ({ id: Number(r.id), name: r.name, photo: r.photo_url, role: roleOf(r.kind), company: hostOf(r.site), site: r.site, logo: r.has_logo, look: r.look, guess: r.guess }))
}
/** Who of all is shown right now. */
export const shownNow = async (db: Tx | typeof sql = sql): Promise<number[]> => (await db`select id from intro_people where ${isShown()}`).map((r) => Number(r.id))

/** "Show them", or "Not now", which holds until they look different. seen: the look the owner's page showed. */
export async function decideShown(who: Asker, id: number, seen: string, yes: boolean): Promise<{ ok: true } | { error: string }> {
  if (!isOwner(who.xUserId)) return { error: NOT_YOU }
  const done = Number.isSafeInteger(id) ? await sql`update intro_people set front_look = ${seen}, front_ok = ${yes} where id = ${id} and ${wants()} and ${look()} = ${seen} returning 1` : []
  return done.length ? { ok: true } : { error: 'They changed something, or no longer want to be shown. Have a look again.' }
}
