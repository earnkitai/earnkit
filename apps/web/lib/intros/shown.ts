import type { TowerPerson } from '../../app/ui/front/Flight'
import { sql } from '../db'
import { hostOf, KIND_LABEL, type Meet } from '../intro-terms'
import { toLogo, type Logo } from './logo'

/**
 * The people on the towers of the home page. Only who turned "Show me on EarnKit" on, has a confirmed address and a photo. Every field
 * is picked by hand, and none says what they need, build or look for.
 */

/** As many as the city has places for (lib/front/flight.ts). */
const PLACES = 4
/** The home page never waits longer than this for them. */
const PATIENCE_MS = 1_000

/** Not while a founder is told that someone would like to meet them, or is about to be: the faces here are few enough to guess from. */
const isShown = () => sql`shown and email is not null and photo_url is not null and not exists (select 1 from intros i where i.person_id = intro_people.id and i.state in ('asked', 'yes'))`

/** Others each time, when there are more than places. Nobody when the database has trouble. */
export async function shownPeople(): Promise<TowerPerson[]> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<[]>((r) => { timer = setTimeout(() => r([]), PATIENCE_MS) })
  const read = sql`select id, name, photo_url, kind, site, logo is not null as has_logo, md5(site) as v from intro_people where ${isShown()} order by random() limit ${PLACES}`.then(
    (rows) => rows.map((r) => ({
      name: r.name, photo: r.photo_url, role: r.kind === 'other' ? '' : KIND_LABEL[r.kind as Meet], company: hostOf(r.site), logo: r.has_logo ? `/intro/logo/${r.id}?v=${r.v.slice(0, 8)}` : undefined,
    })),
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
