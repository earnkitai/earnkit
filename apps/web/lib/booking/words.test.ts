import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * v7.2: every state word a person sees comes from statusOf (Requested, Accepted, Locked, Live, Paid, Refunded,
 * Flagged, Closed). The v7.1 words never come back in the booking screens.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const DIRS = ['app/ui/booking', 'app/bookings', 'app/b']

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|css)$/.test(n) && !/\.test\./.test(n) ? [p] : []
  })
}
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

test('no user-facing string in the booking screens says Funded, Released, Change or Booked', () => {
  const bad: string[] = []
  for (const d of DIRS) {
    for (const f of files(join(ROOT, d))) {
      stripComments(readFileSync(f, 'utf8'))
        .split('\n')
        .forEach((line, i) => {
          if (/\b(Funded|Released|Change|Booked)\b/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`)
        })
    }
  }
  assert.deepEqual(bad, [])
})
