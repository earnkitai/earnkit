import { test, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { migrate, sql } from '../db'
import { isTestDb, resetKitForTests } from '../test-db'
import { creatorByXUserId, liveCreatorByHandle } from '../creator'
import { creatorJsonLd } from '../creator-page'
import { lookup, lookupSelf } from '../lookup'
import { findOffer, offerTarget } from '../offer-target'
import { searchCreators } from '../search'
import * as list from './list'
import { goLiveWithCalls, myCallProfile, setCallLink } from './profile'
import { findCallPeople } from './wants'

/**
 * A person's booking link is for them and a founder who has paid. Two guards: what the public functions really return,
 * and which files may touch the column at all, so a new function can't leak it without this test being changed.
 */

const run = isTestDb()
const root = join(__dirname, '../..')
const ID = 'x-linked'
const SECRET = 'https://cal.com/private-marker-4711'

beforeEach(async () => {
  if (!run) return
  await migrate()
  await resetKitForTests()
  await sql`insert into creators (x_user_id, handle, handle_lc, name, live, price_post, formats_on) values (${ID}, 'linked', 'linked', 'Linked', true, 100, '{post}')`
  await sql`insert into x_profiles (x_user_id, handle, handle_lc, name, typical_reach, engagement, fetched_at) values (${ID}, 'linked', 'linked', 'Linked', 10000, 0.01, now())`
  await goLiveWithCalls(ID, { roles: ['founder'], for: ['advice'], price: 100 })
  await setCallLink(ID, SECRET)
})
after(async () => {
  if (run) {
    await resetKitForTests()
    await sql.end()
  }
})

test('nothing a public page reads returns the booking link', { skip: !run }, async () => {
  assert.equal((await myCallProfile(ID))?.link, SECRET, 'the link is there to leak')
  const page = await liveCreatorByHandle('linked')
  const out: Record<string, unknown> = {
    liveCreatorByHandle: page,
    creatorJsonLd: creatorJsonLd(page!, 'https://example.com'),
    creatorByXUserId: await creatorByXUserId(ID),
    searchCreators: await searchCreators(),
    lookup: await lookup('linked'),
    lookupSelf: await lookupSelf(ID),
    offerTarget: await offerTarget('linked'),
    findOffer: await findOffer('linked', '10.9.9.9'),
    listCallPeople: await list.listCallPeople(),
    findCallPeople: await findCallPeople({ q: 'linked' }, { ip: '10.9.9.9' }),
  }
  for (const f of Object.keys(list)) assert.ok(typeof (list as Record<string, unknown>)[f] !== 'function' || f in out, `add ${f} to this test`)
  for (const [f, v] of Object.entries(out)) {
    const s = JSON.stringify(v)
    assert.match(s, /linked/i, `${f} found the person`)
    assert.doesNotMatch(s, /private-marker|call_?link/i, f)
  }
})

function sources(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.tsx?$/.test(n) && !/\.test\.ts$/.test(n)) out.push(p)
  }
  return out
}

test('only these files may read the link or a whole creators row', () => {
  const files = [...sources(join(root, 'app')), ...sources(join(root, 'lib'))].map((p) => ({ f: relative(root, p), src: readFileSync(p, 'utf8') }))
  const using = (re: RegExp) => files.filter((x) => re.test(x.src)).map((x) => x.f).sort()
  // Adding a file here means it gives the link to its owner or to a founder who has paid, and nobody else.
  assert.deepEqual(using(/\bcall_link\b/), ['lib/calls/profile.ts'])
  assert.deepEqual(using(/\bmyCallProfile\b/), ['lib/calls/profile.ts', 'lib/home.ts'])
  assert.deepEqual(using(/\bcreatorHome\b/), ['app/home/page.tsx', 'lib/home.ts'])
  // `select *`, `c.*` or `returning *` on creators would carry it without naming it.
  assert.deepEqual(using(/select\s+(\w+\.)?\*(?:(?!\bfrom\b)[^`])*\bfrom\s+(kit\.)?creators\b|\b(update|insert into)\s+(kit\.)?creators\b[^`]*returning\s+(\w+\.)?\*|\bc\.\*/i), [])
})
