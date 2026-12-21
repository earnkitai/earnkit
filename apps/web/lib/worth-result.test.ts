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
