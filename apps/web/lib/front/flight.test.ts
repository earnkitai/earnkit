import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import hero from '../../public/hero/hero.json'
import { PHONE_MAX, REST, scene, shows, spots, towerAt, type Hero } from './flight'

const H = hero as unknown as Hero
const root = join(__dirname, '../..')

test('the picture covers the screen at every size and is not stretched', () => {
  for (const [W, Hh] of [[1440, 900], [1280, 800], [2560, 1080], [820, 1180], [390, 844], [360, 640], [430, 932], [700, 500]]) {
    const phone = W <= PHONE_MAX
    const side = phone ? H.phone : H.desktop
    const s = scene(W, Hh, side, phone)
    assert.ok(s.x <= 0 && s.y <= 0 && s.x + s.w >= W && s.y + s.h >= Hh, `${W}x${Hh}`)
    assert.ok(Math.abs(s.w / s.h - side.w / side.h) < 1e-9)
  }
})

test('a tower is found between two steps, at both ends, and not when it is out of sight', () => {
  const side = { towers: { a: [[0, 0], [1, 0.5], null] as ([number, number] | null)[] } }
  assert.deepEqual(towerAt(side, 'a', 0), [0, 0])
  assert.deepEqual(towerAt(side, 'a', 0.25), [0.5, 0.25])
  assert.equal(towerAt(side, 'a', 0.75), null)
  assert.equal(towerAt(side, 'a', 1), null)
  assert.equal(towerAt(side, 'nowhere', 0), null)
  assert.deepEqual(towerAt(side, 'a', -3), [0, 0])
})

test('the phone has its own places for the same tower: its picture is a crop of the wide one', () => {
  for (const p of [0, 0.25, 0.4, 0.5]) {
    const wide = towerAt(H.desktop, 'woolworth', p)!
    const phone = towerAt(H.phone, 'woolworth', p)!
    // The crop is 0.36 of the width around 0.475 (web.sh).
    assert.ok(Math.abs(phone[0] - (wide[0] - (0.475 - 0.18)) / 0.36) < 0.004, `at ${p}`)
    assert.equal(phone[1], wide[1])
  }
})

test('there is a card for each person up to the towers, each on its own tower, all with places in hero.json', () => {
  for (const [n, desktop, phone] of [[0, 0, 0], [1, 1, 1], [2, 2, 2], [4, 4, 2], [30, 4, 2]]) {
    const s = spots(n)
    assert.equal(s.desktop.length, desktop)
    assert.equal(s.phone.length, phone)
    for (const [k, list] of Object.entries(s) as ['desktop' | 'phone', typeof s.desktop][]) {
      assert.equal(new Set(list.map((x) => x.tower)).size, list.length)
      for (const x of list) assert.ok(H[k].towers[x.tower], x.tower)
    }
  }
})

test('on a still picture at most two people stand, far apart', () => {
  assert.deepEqual([0, 1, 9].map((n) => [spots(n, true).desktop.length, spots(n, true).phone.length]), [[0, 0], [1, 1], [2, 1]])
  const [a, b] = spots(9, true).desktop.map((s) => towerAt(H.desktop, s.tower, 0)!)
  assert.ok(Math.abs(a[0] - b[0]) > 0.3)
})

test('someone stands on a tower on the first screen of a desktop, from the first person on', () => {
  for (const square of [false, true]) for (const n of [1, 2, 4]) assert.ok(spots(n, false, square).desktop.some((s) => shows(s, REST, 1) > 0.9), String(n))
})

test('a card comes and goes smoothly, and the first one waits for the page', () => {
  const s = { tower: 'x', from: 0.1, to: 0.5 }
  assert.deepEqual([0, 0.1, 0.3, 0.5, 0.9].map((p) => shows(s, p, 1)), [0, 0, 1, 0, 0])
  assert.equal(shows({ ...s, from: 0 }, 0, 0), 0)
  assert.equal(shows({ ...s, from: 0 }, 0, 1), 1)
})

test('the files hero.json names are there, inside the budget, and nothing else is', () => {
  const dir = join(root, 'public/hero')
  const named = [H.desktop, H.phone].flatMap((s) => [s.video, s.avif, s.jpg])
  for (const f of named) assert.ok(existsSync(join(dir, f)), f)
  assert.deepEqual(readdirSync(dir).filter((f) => !f.startsWith('.')).sort(), [...named, 'hero.json'].sort())
  assert.ok(statSync(join(dir, H.desktop.video)).size < 6.1e6)
  assert.ok(statSync(join(dir, H.phone.video)).size < 2.6e6)
  for (const f of named) assert.match(f, /\.[0-9a-f]{8}\.\w+$/, 'a name that changes with the file, because it is cached for good')
})

test('the size of the picture in front.css is the one here', () => {
  const css = readFileSync(join(root, 'app/ui/front/front.css'), 'utf8')
  assert.match(css, /\*1\.035\)/)
  assert.match(css, /--low:\.62/)
  assert.match(css, /--ar:calc\(var\(--par\)\);--low:\.5/)
  assert.ok(css.includes(`@media (max-width:${PHONE_MAX}px)`))
})
