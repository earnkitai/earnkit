import { sql } from '../db'
import type { Field, Meet, Other } from '../intro-terms'

/** Test people and intros, written straight to the tables: only for lib/intros/*.test.ts. */
export type Seed = {
  x?: string | null; name?: string; kind?: Meet; meets?: Meet[]; builds?: Field; needs?: Field[]; other?: Other; email?: string
  site?: string; confirmed?: boolean; off?: boolean; at?: Date
}
let n = 0
/** A confirmed person who builds security, wants to meet developers and needs nothing, unless told otherwise. */
export async function seedPerson(o: Seed = {}): Promise<number> {
  n++
  const x = o.x === undefined ? `x-${n}` : o.x
  const at = o.at ?? new Date(Date.UTC(2027, 0, 1) + n * 1000)
  const [r] = await sql`insert into intro_people (x_user_id, name, photo_url, handle, kind, meets, builds, needs, other, site, email, confirmed_at, emails_off, created_at, updated_at)
    values (${x}, ${o.name ?? `Person ${n}`}, ${x ? `https://img.example/${n}.jpg` : null}, ${x ? `handle${n}` : null}, ${o.kind ?? 'founders'}, ${o.meets ?? ['developers']},
      ${o.builds ?? 'security'}, ${o.needs ?? []}, ${sql.json(o.other ?? {})}, ${o.site ?? `https://site${n}.example`}, ${o.email ?? `p${n}@example.com`},
      ${o.confirmed === false ? null : at}, ${o.off === true}, ${at}, ${at}) returning id`
  return Number(r.id)
}
/** Someone the person above would love to meet, and who needs what they build. */
export const seedNeeder = (o: Seed = {}) => seedPerson({ kind: 'developers', meets: ['shops'], builds: 'devtools', needs: ['security'], ...o })
