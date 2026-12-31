import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bioLine, bookFormat, creatorJsonLd, creatorRoute, formatEngagement, FORMATS, offered, pageKind } from './creator-page'
import { FORMATS_ON_SALE, SOLD_WORDS, UNCLAIMED_FORMATS, type Format } from './formats'
import type { PriceSet } from './prices'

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

test('pageKind: posts lead whenever there are any; someone who only takes calls keeps the calls page, also when they are off', () => {
  const call = { price: 200, roles: ['founder' as const], for: ['pitch' as const], notFor: [], followers: null }
  assert.equal(pageKind({ call, callsOff: false, formats: [] }), 'calls')
  assert.equal(pageKind({ call, callsOff: false, formats: ['post'] }), 'posts')
  assert.equal(pageKind({ call: null, callsOff: true, formats: [] }), 'calls_off')
  assert.equal(pageKind({ call: null, callsOff: true, formats: ['post'] }), 'posts')
  assert.equal(pageKind({ call: null, callsOff: false, formats: ['post'] }), 'posts')
})

test('creatorJsonLd offers the call first, and only the call when there are no posts', () => {
  const call = { price: 200, roles: ['founder' as const], for: ['pitch' as const], notFor: [], followers: null }
  const offers = (formats: Format[], prices: PriceSet) => {
    const ld = creatorJsonLd({ handle: 'maya', name: 'Maya', avatarUrl: null, prices, formats, call }, 'https://earnkit.com') as { mainEntity: { makesOffer: { name: string; price: number; url: string }[] } }
    return ld.mainEntity.makesOffer.map((o) => [o.name, o.price, o.url])
  }
  assert.deepEqual(offers([], {}), [['Call', 200, 'https://earnkit.com/@maya']])
  assert.deepEqual(offers(['post'], { post: 60 }), [['Call', 200, 'https://earnkit.com/@maya'], ['Post', 60, 'https://earnkit.com/@maya?book=post']])
})

test('while intros are on nobody is offered as taking calls, whatever they set; off, nothing changes', () => {
  const taking = { call: { price: 100 } as never, callsOff: false, formats: [] as Parameters<typeof pageKind>[0]['formats'] }
  assert.equal(offered(taking, true), taking)
  assert.deepEqual(offered(taking, false), { call: null, callsOff: true, formats: [] })
  assert.equal(pageKind(offered(taking, false)), 'calls_off')
  assert.equal(pageKind(offered({ ...taking, formats: ['post'] }, false)), 'posts')
  const never = { ...taking, call: null }
  assert.equal(offered(never, false), never)
})
