import { test } from 'node:test'
import assert from 'node:assert/strict'
import { basescanTx, offerIntent, payoutIntent, siteHost } from './share'
import { money } from './money'

const SITE = 'https://earnkit.com'
const CODE = 'abcdefghij'
const PREFIX = 'https://x.com/intent/post?text='
const TX = `0x${'ab'.repeat(32)}`
const SCAN = `https://basescan.org/tx/${TX}`

function text(url: string): string {
  assert.ok(url.startsWith(PREFIX), url)
  return decodeURIComponent(url.slice(PREFIX.length))
}

const clean = (s: string) => {
  assert.ok(!s.includes('\u2014'), `em dash in ${s}`)
  assert.ok(!/\p{Extended_Pictographic}/u.test(s), `emoji in ${s}`)
}

test('siteHost drops the scheme and any trailing slash', () => {
  assert.equal(siteHost('https://earnkit.com'), 'earnkit.com')
  assert.equal(siteHost('https://earnkit.com/'), 'earnkit.com')
  assert.equal(siteHost('http://localhost:3127'), 'localhost:3127')
})

test('basescanTx: mainnet and Sepolia hosts, only a full tx hash', () => {
  assert.equal(basescanTx(TX, 'base'), SCAN)
  assert.equal(basescanTx(TX, 'base-sepolia'), `https://sepolia.basescan.org/tx/${TX}`)
  assert.equal(basescanTx(null, 'base'), null)
  assert.equal(basescanTx('0x1234', 'base'), null)
  assert.equal(basescanTx(`${TX}"><script>`, 'base'), null)
})

test('offerIntent is the exact offer post', () => {
  const post = text(offerIntent({ handle: 'maya_builds', priceCents: 15000, format: 'post', code: CODE, site: SITE }))
  assert.equal(post, "Offering @maya_builds $150 for a post on X. Paid in USDC on Base 24h after it's live. earnkit.com/b/abcdefghij")
  const video = text(offerIntent({ handle: 'maya_builds', priceCents: 15000, format: 'video', code: CODE, site: SITE }))
  assert.equal(video, "Offering @maya_builds $150 for a video. Paid in USDC on Base 24h after it's live. earnkit.com/b/abcdefghij")
  const pod = text(offerIntent({ handle: 'maya_builds', priceCents: 15000, format: 'podcast', code: CODE, site: SITE }))
  assert.equal(pod, "Offering @maya_builds $150 for a podcast mention. Paid in USDC on Base 24h after it's live. earnkit.com/b/abcdefghij")
  const quote = text(offerIntent({ handle: 'maya_builds', priceCents: 9000, format: 'quote', code: CODE, site: SITE }))
  assert.equal(quote, "Offering @maya_builds $90 for a quote post on X. Paid in USDC on Base 24h after it's live. earnkit.com/b/abcdefghij")
  for (const s of [post, video, pod, quote]) clean(s)
})

test('payoutIntent is the exact payout post', () => {
  const post = text(payoutIntent({ priceCents: 15000, format: 'post', code: CODE, site: SITE, basescan: SCAN }))
  assert.equal(post, `Got paid $150 for one post on X. Paid in USDC on Base: ${SCAN} earnkit.com/b/abcdefghij`)
  const video = text(payoutIntent({ priceCents: 15000, format: 'video', code: CODE, site: SITE, basescan: SCAN }))
  assert.equal(video, `Got paid $150 for one video. Paid in USDC on Base: ${SCAN} earnkit.com/b/abcdefghij`)
  const pod = text(payoutIntent({ priceCents: 15000, format: 'podcast', code: CODE, site: SITE, basescan: SCAN }))
  assert.equal(pod, `Got paid $150 for one podcast mention. Paid in USDC on Base: ${SCAN} earnkit.com/b/abcdefghij`)
  for (const s of [post, video, pod]) clean(s)
})

test('one formatter for page and post: cents render as money() gives them', () => {
  const offer = text(offerIntent({ handle: 'maya_builds', priceCents: 15050, format: 'post', code: CODE, site: SITE }))
  assert.ok(offer.includes(` ${money(15050)} for `), offer)
  const paid = text(payoutIntent({ priceCents: 15050, format: 'post', code: CODE, site: SITE, basescan: SCAN }))
  assert.ok(paid.startsWith(`Got paid ${money(15050)} for `), paid)
  assert.ok(offer.includes(' $150.50 for '), offer)
})

test('money: whole dollars without decimals, cents always with two', () => {
  assert.equal(money(15000), '$150')
  assert.equal(money(15050), '$150.50')
  assert.equal(money(15005), '$150.05')
  assert.equal(money(120000), '$1,200')
  assert.equal(money(123456), '$1,234.56')
  assert.equal(money(100), '$1')
})
