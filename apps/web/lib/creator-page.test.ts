import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bioLine, bookFormat, creatorJsonLd, creatorRoute, formatEngagement, FORMATS, inviteHref } from './creator-page'
import { FORMATS_ON_SALE, SOLD_WORDS, UNCLAIMED_FORMATS } from './formats'

test('creatorRoute rewrites /@handle and redirects /u/handle', () => {
  assert.deepEqual(creatorRoute('/@maya_builds'), { rewrite: '/u/maya_builds' })
  assert.deepEqual(creatorRoute('/%40Maya_Builds'), { rewrite: '/u/Maya_Builds' })
  assert.deepEqual(creatorRoute('/@maya_builds/opengraph-image'), { rewrite: '/u/maya_builds/opengraph-image' })
  assert.deepEqual(creatorRoute('/u/devtom'), { redirect: '/@devtom' })
  assert.deepEqual(creatorRoute('/u/devtom/'), { redirect: '/@devtom' })
  // Task 7's card stays reachable at its own path.
  assert.equal(creatorRoute('/u/devtom/opengraph-image'), null)
  assert.equal(creatorRoute('/creators'), null)
  assert.equal(creatorRoute('/@'), null)
  assert.equal(creatorRoute('/u/'), null)
})

test('formatEngagement is a percentage with one decimal', () => {
  assert.equal(formatEngagement(0.0312), '3.1%')
  assert.equal(formatEngagement(0.1), '10.0%')
  assert.equal(formatEngagement(null), null)
  assert.equal(formatEngagement(Number.NaN), null)
})

test('bioLine is the first non-empty line, trimmed', () => {
  assert.equal(bioLine('  Building AI tools in public \nmore'), 'Building AI tools in public')
  assert.equal(bioLine('\n\nsecond'), 'second')
  assert.equal(bioLine(null), null)
  assert.equal(bioLine('   '), null)
})

test('bookFormat accepts only the formats on sale: reply is built but off', () => {
  assert.equal(bookFormat('post'), 'post')
  assert.equal(bookFormat('reply'), null)
  assert.equal(bookFormat('quote'), 'quote')
  assert.equal(bookFormat('repost'), null)
  assert.equal(bookFormat('video'), 'video')
  assert.equal(bookFormat('podcast'), 'podcast')
  assert.equal(bookFormat('POST'), null)
  assert.equal(bookFormat(['post']), null)
  assert.equal(bookFormat(undefined), null)
})

test('inviteHref is an X post intent that tags the handle and links the page', () => {
  const href = inviteHref('devtom', 190, 230, 'https://earnkit.com')
  assert.ok(href.startsWith('https://x.com/intent/post?text='))
  const text = new URL(href).searchParams.get('text') ?? ''
  assert.match(text, /@devtom/)
  assert.match(text, /\$190/)
  assert.match(text, /https:\/\/earnkit\.com\/@devtom/)
  assert.ok(!text.includes('\u2014'))
  assert.ok(text.length < 200)
})

test('creatorJsonLd is a ProfilePage about a Person with a USD offer per format on sale, in page order', () => {
  const ld = creatorJsonLd(
    { handle: 'Maya_Builds', name: 'Maya Chen', avatarUrl: 'https://pbs.twimg.com/a.jpg', prices: { post: 180, video: 540, podcast: 300, quote: 90 } },
    'https://earnkit.com',
  ) as Record<string, any>
  assert.equal(ld['@context'], 'https://schema.org')
  assert.equal(ld['@type'], 'ProfilePage')
  assert.equal(ld.url, 'https://earnkit.com/@Maya_Builds')
  const p = ld.mainEntity
  assert.equal(p['@type'], 'Person')
  assert.equal(p.name, 'Maya Chen')
  assert.equal(p.alternateName, '@Maya_Builds')
  assert.equal(p.sameAs, 'https://x.com/Maya_Builds')
  assert.equal(p.image, 'https://pbs.twimg.com/a.jpg')
  assert.equal(p.makesOffer.length, 4)
  assert.deepEqual(p.makesOffer.map((o: any) => [o['@type'], o.priceCurrency, o.price, o.name]), [
    ['Offer', 'USD', 180, 'Post'],
    ['Offer', 'USD', 540, 'Video'],
    ['Offer', 'USD', 90, 'Quote post'],
    ['Offer', 'USD', 300, 'Podcast or Space'],
  ])
  const none = creatorJsonLd({ handle: 'x1', name: 'X', avatarUrl: null, prices: { post: 20, video: 60, podcast: 35, quote: 10 } }, 'https://e.com') as any
  assert.equal('image' in none.mainEntity, false)
})

test('formats on sale: one list, in page order, and no podcast for someone not on EarnKit', () => {
  assert.deepEqual([...FORMATS_ON_SALE], ['post', 'video', 'quote', 'podcast'])
  assert.deepEqual(FORMATS.map((f) => f.key), [...FORMATS_ON_SALE])
  assert.deepEqual([...UNCLAIMED_FORMATS], ['post', 'video', 'quote'])
  assert.equal(FORMATS.find((f) => f.key === 'quote')?.description, 'A quote of your post, with their take')
  // A quote post is its own row, so the Post row no longer names it.
  assert.doesNotMatch(FORMATS.find((f) => f.key === 'post')!.description, /quote/i)
  assert.equal(SOLD_WORDS, 'post, video, quote post or podcast mention')
})
