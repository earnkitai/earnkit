import { test } from 'node:test'
import assert from 'node:assert/strict'
import { docsMarkdown, faqJsonLd } from './docs-copy'
import { INTROS_DOCS } from './docs-intros'
import { FOUNDER_OPEN, ASK_EVERY_DAYS } from './intros/match'
import { ANSWER_DAYS, PAY_DAYS } from './intros/intro'
import { INTROS_SITE } from './front/meta'
import { PRIVACY, TERMS } from './legal-intros'
import { introsLlmsTxt } from './llms'

const SITE = 'https://earnkit.com'
const docs = docsMarkdown(SITE, INTROS_DOCS)
const llms = introsLlmsTxt(SITE)
const terms = TERMS.flatMap((s) => [s.title, ...s.p]).join('\n')
const privacy = PRIVACY.flatMap((s) => [s.title, ...s.p]).join('\n')
const all = [docs, llms, terms, privacy, JSON.stringify(INTROS_SITE)].join('\n')

test('no em dash, no emoji, and nobody claims a lawyer looked', () => {
  assert.doesNotMatch(all, /\u2014|\p{Extended_Pictographic}/u)
  assert.doesNotMatch(all, /lawyer|legal advice|GDPR|compliant/i)
})

test('intros come first, and calls and grants are not for sale anywhere', () => {
  assert.equal(INTROS_DOCS.sections[0].id, 'intros')
  assert.equal(INTROS_DOCS.sections.at(-1)!.id, 'calls')
  assert.doesNotMatch(all, /\bgrants?\b/i)
  const calls = docs.slice(docs.indexOf('## Calls booked before'), docs.indexOf('## FAQ'))
  assert.doesNotMatch(docs.replace(calls, ''), /\bcalls\b|a call\b|\/people|\/calls/i)
  assert.doesNotMatch(llms, /\bcalls\b|a call\b|\/people/i)
  assert.match(calls, /doesn't offer paid calls any more/)
})

test('the price, both refund promises, and how they are approved, wherever money is explained', () => {
  for (const t of [docs, terms, llms]) {
    assert.match(t, /\$400/)
    assert.match(t, /not the right person/)
    assert.match(t, /didn't meet|don't meet/)
    assert.match(t, /first refund (then )?goes out (by itself|without us having a look)/)
    assert.match(t, /3 days/)
    assert.match(t, /5 to 10 business days/)
    assert.match(t, /[Nn]obody is promised a customer|can't promise that/)
  }
})

test('the numbers are those of the rules', () => {
  assert.match(docs, new RegExp(`${ANSWER_DAYS} days to answer, and after a yes you have ${PAY_DAYS} days to pay`))
  assert.match(terms, new RegExp(`${ANSWER_DAYS} days to answer, and you then have ${PAY_DAYS} days to pay`))
  assert.equal(FOUNDER_OPEN, 3)
  assert.match(docs, /three intros open/)
  assert.equal(ASK_EVERY_DAYS, 14)
  assert.match(docs, /one new founder in two weeks/)
})

test('every link of ours in terms and docs leads to a section that is there', () => {
  const ids = new Set(INTROS_DOCS.sections.map((s) => s.id))
  for (const [, id] of [...all.matchAll(/\/docs#([\w-]+)/g), ...docs.matchAll(/\]\(#([\w-]+)\)/g)]) assert.ok(ids.has(id), id)
  const qs = INTROS_DOCS.faq.map((f) => f.q)
  assert.equal(new Set(qs).size, qs.length)
  assert.equal(faqJsonLd(INTROS_DOCS.faq).mainEntity.length, qs.length)
})

test('what privacy names is what the code uses', () => {
  for (const w of ['Stripe', 'Resend', 'Show me on EarnKit', 'Stop these emails', 'icon', 'deleted after about a day']) assert.ok(privacy.includes(w), w)
})
