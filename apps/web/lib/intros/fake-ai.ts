import type { Model } from './ai'

/**
 * A model that lives in this process, for tests and local use (KIT_FAKE_AI=1, never in production). Nothing leaves this computer:
 * the websites it is asked about are not opened either, but made up here from their address (fakePage).
 */
export const fakeAiOn = () => process.env.KIT_FAKE_AI === '1' && process.env.NODE_ENV !== 'production'

type Body = Parameters<Model>[0]
type State = { asked: Body[]; /** What it answers: an object goes back as JSON. Throwing is no answer. */ on: (body: Body) => unknown }

/** The first two who may be paired. */
function pairs(asked: string): unknown {
  const { people, paired } = JSON.parse(asked.split('\n')[1]) as { people: { n: number; can_be_founder: boolean; can_be_asked: boolean }[]; paired: number[][] }
  for (const f of people) for (const p of people) {
    if (f !== p && f.can_be_founder && p.can_be_asked && !paired.some((x) => x.includes(f.n) && x.includes(p.n))) return { pairs: [{ founder: f.n, person: p.n, why: 'The person sells online, and the founder makes checkouts safer.' }] }
  }
  return { pairs: [] }
}
/** quiet.example says nothing clear, broken.example gets no answer, and slow.example one after everybody gave up. Everyone else makes security checks. */
async function line(body: Body): Promise<unknown> {
  const asked = String(body.messages[0].content)
  if (asked.startsWith('<people>')) return pairs(asked)
  if (asked.includes('broken.example')) throw new Error('no answer')
  if (asked.includes('slow.example')) await new Promise((r) => setTimeout(r, 12_000))
  return asked.includes('quiet.example') ? { clear: false, line: '' } : { clear: true, line: 'security checks for small fintech teams' }
}
const fresh = (): State => ({ asked: [], on: line })
// On globalThis: Next loads a module more than once, and every copy must see the same.
const held = globalThis as { kitFakeAi?: State }
export const fakeAi = {
  get state() { return (held.kitFakeAi ??= fresh()) },
  reset: () => void (held.kitFakeAi = fresh()),
  answer: (async (body) => {
    fakeAi.state.asked.push(body)
    const text = JSON.stringify(await fakeAi.state.on(body))
    return { stop_reason: 'end_turn', content: [{ type: 'text', text, citations: null }] }
  }) as Model,
}
export const fakePage = (site: string): string => `<title>${new URL(site).hostname}</title><p>A made-up page for tests, with a few words on it.</p>`
