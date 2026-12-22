import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

// v7.2 removed the v7.1 pending/abandoned/change/reauth states, the go link and the link preview.
const ROOT = resolve(__dirname, '../..')
const PATHS = ['lib/booking', 'lib/notify', 'lib/home.ts', 'app/b', 'app/bookings', 'app/admin', 'app/ui/booking']
const BANNED: [string, RegExp][] = [
  ["'pending' as a booking state", /(state\s*(=|:|===|!==|==)\s*'pending'|'pending'\s+as\s+BookingState)/],
  ["'abandoned'", /'abandoned'/],
  ["'change_requested'", /'change_requested'/],
  ['reauth', /reauth/],
  ['stale_payment', /stale_payment/],
  ['go_code', /go_code/],
  ['earnkit.com/go', /earnkit\.com\/go/],
  ['linkPreview', /linkPreview/],
]

function files(p: string): string[] {
  const full = join(ROOT, p)
  if (statSync(full).isFile()) return [full]
  return readdirSync(full, { withFileTypes: true }).flatMap((e) => {
    const rel = join(p, e.name)
    if (e.isDirectory()) return files(rel)
    return /\.tsx?$/.test(e.name) ? [join(ROOT, rel)] : []
  })
}

test('no v7.1 states or paths remain in the booking code', () => {
  const hits: string[] = []
  for (const f of PATHS.flatMap(files)) {
    // This file is skipped. In sweep.test.ts only the lines that plant a v7.1 leftover row on purpose (marked
    // "v7.1 leftover") are skipped; the rest of that file is guarded.
    if (f.endsWith('no-v71-states.test.ts')) continue
    let src = readFileSync(f, 'utf8')
    if (f.endsWith('sweep.test.ts')) src = src.split('\n').filter((l) => !l.includes('v7.1 leftover')).join('\n')
    for (const [name, re] of BANNED) if (re.test(src)) hits.push(`${f.replace(ROOT + '/', '')}: ${name}`)
  }
  assert.deepEqual(hits, [])
})
