import { FIELD_LABEL, KIND_LABEL, MAX_OTHER, MAX_PICKS, MEET_LABEL, NEED_WORDS, type Field, type Meet, type Other } from './intro-terms'

/**
 * A link to /intro with answers filled in, for assistants (get_intro) and for our own pages: /intro?meet=crypto&you=Consultant. Anyone can
 * make one, so it only ever fills in the form: whoever opens it sees the answers, can change them, and sends them themselves.
 * What is not one of our choices is taken as their own words. Pure and safe in the browser.
 */
export type Filled = { meets?: Meet[]; kind?: Meet; builds?: Field; needs?: Field[]; other?: Other }
/** An answer that isn't there is a question left open. needs: [] says they need nothing right now. */
export type Told = { meet: string[]; kind?: string; builds?: string; needs?: string[] }
const NOTHING = 'none'
const isNothing = (s: string) => /^(none|nothing)$/i.test(s.trim())

/** "a security tool", "Security" and "security" are one. */
const plain = (s: string) => s.trim().toLowerCase().replace(/^an? /, '').replace(/s$/, '')
const table = <T extends string>(...labels: Record<T, string | null>[]) =>
  new Map(labels.flatMap((l) => (Object.entries(l) as [T, string | null][]).flatMap(([k, label]) => [[plain(k), k], ...(label ? [[plain(label), k]] : [])] as [string, T][])))
const MEET_OF = table<Meet>(MEET_LABEL, KIND_LABEL)
const FIELD_OF = table<Field>(FIELD_LABEL, NEED_WORDS)

/** One line of at most MAX_OTHER, cut between words where there are any. */
function words(s: string): string {
  const all = s.slice(0, 1000).toWellFormed().replace(/[\s\p{Cc}]+/gu, ' ').replace(/\p{Cf}/gu, '').trim()
  if (all.length <= MAX_OTHER) return all
  const cut = all.slice(0, MAX_OTHER + 1)
  return (cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut.slice(0, MAX_OTHER).replace(/[\uD800-\uDBFF]$/, '')).trim()
}
const says = (s: string) => /[\p{L}\p{N}]/u.test(s) && !/^(other|some(one|thing) else)$/i.test(s.trim())
/** Our choices among these, and the rest as one line of their own words. "Something else" without words leaves the question open. */
function sort<T extends string>(all: string[], of: Map<string, T>): { picks: T[]; own: string } {
  const some = all.slice(0, 20).filter(says).map((s) => ({ s, pick: of.get(plain(s)) ?? ('other' as T) }))
  return { picks: [...new Set(some.map((x) => x.pick))].slice(0, MAX_PICKS), own: words(some.filter((x) => x.pick === 'other').map((x) => x.s).join(', ')) }
}

export function introPath(a: Told): string {
  const q = new URLSearchParams()
  const add = <T extends string>(name: string, all: string[], of: Map<string, T>) => {
    const { picks, own } = sort(all, of)
    for (const p of picks) q.append(name, p === 'other' ? own : p)
  }
  add('meet', a.meet, MEET_OF)
  if (a.kind) add('you', [a.kind], MEET_OF)
  if (a.builds) add('build', [a.builds], FIELD_OF)
  if (a.needs) a.needs.every(isNothing) ? q.append('need', NOTHING) : add('need', a.needs, FIELD_OF)
  return `/intro${q.size ? `?${q}` : ''}`
}

/** What a link says, read by the page. */
export function filledIn(sp: Record<string, string | string[] | undefined>): Filled {
  const all = (name: string) => [sp[name] ?? []].flat()
  const [meet, you, build, need] = [sort(all('meet'), MEET_OF), sort(all('you').slice(0, 1), MEET_OF), sort(all('build').slice(0, 1), FIELD_OF), sort(all('need').filter((n) => !isNothing(n)), FIELD_OF)]
  const own = (k: keyof Other, s: { picks: string[]; own: string }): Other => (s.picks.includes('other') ? { [k]: s.own } : {})
  return {
    ...(meet.picks.length && { meets: meet.picks }), ...(you.picks[0] && { kind: you.picks[0] }), ...(build.picks[0] && { builds: build.picks[0] }),
    ...((need.picks.length || all('need').some(isNothing)) && { needs: need.picks }),
    other: { ...own('kind', you), ...own('meets', meet), ...own('builds', build), ...own('needs', need) },
  }
}
