import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { WorthResult } from '../app/ui/WorthResult'

const html = (kind: 'paused' | 'busy') => renderToStaticMarkup(createElement(WorthResult, { result: { kind }, site: 'https://earnkit.com' }))

test('WorthResult: paused says lookups are paused, never busy copy', () => {
  const out = html('paused')
  assert.match(out, /Lookups are paused right now\. Try again soon\./)
  assert.doesNotMatch(out, /Try again tomorrow/)
  assert.doesNotMatch(out, /—/)
})

test('WorthResult: busy still points to tomorrow', () => {
  assert.match(html('busy'), /Lots of lookups today\. Try again tomorrow/)
})

test('WorthResult: a range that collapses to one price says "About $20", never "$20–20"', () => {
  const result = { kind: 'other' as const, handle: 'small', name: 'Small', avatarUrl: null, reach: 1200, range: { low: 20, high: 20 } }
  const out = renderToStaticMarkup(createElement(WorthResult, { result: result as never, site: 'https://earnkit.com' }))
  assert.match(out, /About \$20/)
  assert.doesNotMatch(out, /20–20/)
  assert.match(out, /a post · not on EarnKit yet/)
  assert.match(decodeURIComponent(out), /worth about \$20 on EarnKit/)
})

test('WorthResult: a real range still shows low–high', () => {
  const result = { kind: 'other' as const, handle: 'big', name: 'Big', avatarUrl: null, reach: 65000, range: { low: 280, high: 340 } }
  const out = renderToStaticMarkup(createElement(WorthResult, { result: result as never, site: 'https://earnkit.com' }))
  assert.match(out, /\$280–340/)
})
