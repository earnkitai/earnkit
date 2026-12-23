import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = join(__dirname, '..')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

test('no page says money is locked before the yes', () => {
  const files = new Set([
    ...walk(join(root, 'app')),
    ...walk(join(root, 'lib')),
    join(root, 'app/llms.txt/route.ts'),
    join(root, 'app/llms-full.txt/route.ts'),
    join(root, 'lib/llms.ts'),
    join(root, 'lib/docs-copy.ts'),
  ])
  const hits: string[] = []
  for (const f of files) {
    if (f.endsWith('copy-guard.test.ts')) continue
    const lines = readFileSync(f, 'utf8').split('\n')
    lines.forEach((l, i) => {
      if (/locked[^.]{0,30}before you say yes/i.test(l)) hits.push(`${f}:${i + 1}`)
    })
  }
  assert.deepEqual(hits, [])
})

test('HowItWorks shows Locked, not Funded', () => {
  const src = readFileSync(join(root, 'app/ui/HowItWorks.tsx'), 'utf8')
  assert.match(src, /Locked<\/span>/)
  assert.doesNotMatch(src, />Funded/)
})

test('no em dash in the changed copy files', () => {
  for (const f of ['app/ui/HowItWorks.tsx', 'app/ui/PayoutSheet.tsx']) {
    assert.ok(!readFileSync(join(root, f), 'utf8').includes('\u2014'), f)
  }
})

test('no page says the creator is paid on posting: it is 24 hours after', () => {
  const hits: string[] = []
  for (const f of [...walk(join(root, 'app')), ...walk(join(root, 'lib'))]) {
    if (f.endsWith('.test.ts')) continue
    readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
      if (/the moment it(&apos;|')s live|once it(&apos;|')s live|until the post is live|paid after you post/i.test(l)) hits.push(`${f}:${i + 1}`)
    })
  }
  assert.deepEqual(hits, [])
  assert.match(readFileSync(join(root, 'app/ui/HowItWorks.tsx'), 'utf8'), /24 hours after it&apos;s live\. No fees for creators\./)
})
