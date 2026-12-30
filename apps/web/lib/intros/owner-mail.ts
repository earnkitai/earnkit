import { createHash } from 'node:crypto'
import { ownerXIds } from '../booking/store'
import { now as clockNow } from '../clock'
import { sql } from '../db'
import { plainEmail } from '../email-address'
import { hostOf } from '../intro-terms'
import { siteUrl } from '../site'
import { DAY_MS, introsOn, MONEY_MAIL, oneAtATime, OWNER_SAYS, type OwnerWhy, type Tx } from './base'
import { refundWaits } from './money-back'
import { isApproved } from './people'
import { askToBeShown } from './shown'
import { openSuggestions } from './suggest'

/**
 * What the owner has to hear about intros (v8.1): plain emails to the owner's address (to), through the same outbox (mail.ts). Each thing is
 * told once (kit.intro_told), and at most one email of each kind goes out in a day: what comes up meanwhile is in the next one. Only a
 * payment they heard of that turns out to be disputed does not wait: what we told them to do about it is wrong now.
 */
export type OwnerNews = 'problem' | 'match' | 'refund' | 'waiting'
const NEWS: OwnerNews[] = ['problem', 'match', 'refund', 'waiting']

/** A founder paid this long ago and never asked for the introduction. */
export const UNUSED_DAYS = 7

export const MAIL: Record<string, string> = {
  confirm: 'the code to confirm an address', ask: 'the question to the person', yes: 'the news of a yes', meet: 'the introduction', remind_1: 'a reminder to the founder', remind_5: 'a reminder to the founder',
  did_you_meet: '“Did you two meet?”', did_you_too: '“Did you two meet?” to the person', refund: 'the news of a refund', returned: 'the news of a payment that went back',
}

/** what: its name for good. The same trouble starting again later is a new one, as it carries the time it began. */
type Item = { what: string; line: string; /** Told before for another reason, and wrong since. */ urgent?: string }

/** Everything of one kind that waits for the owner now, oldest first. Suggestions and who asks to be shown go with the matches: with the problems it could hold up one about money for a day. While intros are off, only what is about money. */
async function open(kind: OwnerNews, now: Date, db: Tx | typeof sql = sql): Promise<Item[]> {
  const pair = db`from intros i join intro_people f on f.id = i.founder_id join intro_people p on p.id = i.person_id`
  const on = introsOn()
  if (kind === 'match') {
    if (!on) return []
    const rows = await db`select i.code, i.by_hand, to_jsonb(f) - 'logo' as f, p.name as p ${pair} where i.state = 'found' order by i.id`
    const faces = (await askToBeShown(db)).map((p) => ({ what: `front:${p.id}:${createHash('sha256').update(p.look).digest('hex').slice(0, 16)}`, line: `${p.name} (${p.company}) would like to be on the home page.` }))
    const ideas = (await openSuggestions(db)).map((s) => ({ what: `idea:${s.id}`, line: `A suggestion: ${s.founder.name} (${hostOf(s.founder.site)}) and ${s.person.name}.` }))
    // One they paired by hand is no news to them, unless the founder looks different since.
    return [...rows.filter((r) => !r.by_hand || !isApproved(r.f)).map((r) => ({ what: `match:${r.code}`, line: `${r.f.name} (${r.f.site.replace(/^https?:\/\//, '')}) would meet ${r.p}. Intro ${r.code}.` })), ...ideas, ...faces]
  }
  if (kind === 'refund') {
    return (await db`select i.code, i.refund_why, i.person_says, i.person_asked_at, f.name as f, p.name as p ${pair} where i.refund_by = 'owner' order by i.refund_asked_at, i.id`).map((r) => ({
      what: `refund:${r.code}`, line: `${r.f} asked for their money back: ${r.refund_why === 'not_met' ? 'they didn’t meet' : 'not the right person'}. ${refundWaits({ refundWhy: r.refund_why, personSays: r.person_says, asked: r.person_asked_at !== null }, r.p)} Intro ${r.code}.`,
    }))
  }
  if (kind === 'waiting') {
    return (await db`select i.code, f.name as f, p.name as p ${pair} where i.state = 'paid' and i.paid_at <= ${new Date(now.getTime() - UNUSED_DAYS * DAY_MS)} order by i.paid_at, i.id`).map((r) => ({
      what: `waiting:${r.code}`, line: `${r.f} paid to meet ${r.p}. Intro ${r.code}.`,
    }))
  }
  const rows = await db`select code, null as payment, owner_why as why, owner_since as since, null as mail from intros where owner_why is not null
    union all select i.code, b.payment_id, b.owner_why, b.owner_since, null from intro_returns b join intros i on i.id = b.intro_id where b.owner_why is not null
    union all select i.code, e.dedupe_key, e.kind, e.gave_up_at, e.error from intro_emails e left join intros i on i.id = e.intro_id where e.gave_up_at is not null and e.kind <> 'owner' ${on ? db`` : db`and e.kind in ${db(MONEY_MAIL)}`}
    order by since`
  return rows.map((r) => {
    const at = `Since ${(r.since as Date).toISOString().slice(0, 10)}.`
    if (r.mail !== null) return { what: `email:${r.payment}:${r.since.getTime()}`, line: `${r.code ? `Intro ${r.code}` : 'Someone new'}: we couldn’t send ${MAIL[r.why]} (${r.mail}). ${at}` }
    const of = `${r.payment ?? r.code}:`
    return { urgent: r.why === 'disputed' ? of : undefined, what: `${of}${r.why}:${r.since.getTime()}`, line: `Intro ${r.code}${r.payment ? ', a payment we sent back' : ''}: ${OWNER_SAYS[r.why as OwnerWhy]} ${at}` }
  })
}

/** KIT_OWNER_EMAIL. Without it the confirmed address of the owner's own row, else the one on their creator profile (KIT_OWNER_X_IDS). Never logged. */
async function to(): Promise<string | null> {
  const set = process.env.KIT_OWNER_EMAIL?.trim()
  if (set) return set
  const ids = ownerXIds()
  if (!ids.length) return null
  const [r] = await sql`select email from (
      select email, 1 as at, x_user_id from intro_people where x_user_id in ${sql(ids)} union all select email, 2, x_user_id from creators where x_user_id in ${sql(ids)}
    ) o where coalesce(trim(email), '') <> '' order by at, array_position(${ids}::text[], x_user_id) limit 1`
  return r ? plainEmail(r.email) : null
}

/** Makes an email due for each kind with something the owner hasn't heard, unless one of that kind was made in the last day and not closed unsent. Returns how many. */
export async function queueOwnerNews(now: Date = clockNow()): Promise<number> {
  if (!(await to())) return 0
  let n = 0
  for (const kind of NEWS) {
    n += await sql.begin(async (t) => {
      const tx = t as unknown as Tx
      await oneAtATime(tx, 'owner')
      const today = (await tx`select 1 from intro_emails where kind = 'owner' and starts_with(dedupe_key, ${`owner:${kind}:`}) and created_at > ${new Date(now.getTime() - DAY_MS)} and closed_at is null limit 1`).length > 0
      const items = await open(kind, now, tx)
      const told = items.length ? new Set((await tx`select what from intro_told where what in ${tx(items.map((i) => i.what))}`).map((r) => r.what)) : new Set()
      const fresh = items.filter((i) => !told.has(i.what))
      if (!fresh.length) return 0
      if (today) {
        const changed = fresh.flatMap((i) => i.urgent ?? [])
        if (!changed.length || !(await tx`select 1 from intro_told t join unnest(${changed}::text[]) c on starts_with(t.what, c) limit 1`).length) return 0
      }
      const key = `owner:${kind}:${now.toISOString()}`
      await tx`insert into intro_emails (dedupe_key, kind, created_at) values (${key}, 'owner', ${now})`
      await tx`insert into intro_told ${tx(fresh.map((i) => ({ what: i.what, email: key })))}`
      return 1
    })
  }
  return n
}

const TITLE: Record<OwnerNews, (n: number) => string> = {
  problem: (n) => (n === 1 ? 'Something needs you on EarnKit' : `${n} things need you on EarnKit`),
  match: (n) => (n === 1 ? 'A match waits for your yes' : `${n} matches wait for your yes`),
  refund: (n) => (n === 1 ? 'A refund waits for your yes' : `${n} refunds wait for your yes`),
  waiting: (n) => (n === 1 ? 'A founder paid a week ago and wasn’t introduced yet' : `${n} founders paid a week ago and weren’t introduced yet`),
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** What this one says now. Null when everything in it is solved, or there is no address. What it no longer says was not told, so it may come again. */
export async function ownerEmail(key: string, now: Date): Promise<{ to: string; subject: string; html: string; text: string } | null> {
  const kind = key.split(':')[1] as OwnerNews
  const mine = new Set((await sql`select what from intro_told where email = ${key}`).map((r) => r.what))
  const still = (await open(kind, now)).filter((i) => mine.has(i.what))
  await sql`delete from intro_told where email = ${key} and what <> all (${still.map((i) => i.what)}::text[])`
  const lines = still.map((i) => i.line.replace(/[\p{Cc}\s]+/gu, ' '))
  const address = await to()
  if (!lines.length || !address) return null
  const all = (what: string) => still.every((i) => i.what.startsWith(what))
  const n = lines.length
  const subject = kind !== 'match' || all('match:') ? TITLE[kind](n)
    : all('idea:') ? (n === 1 ? 'A suggestion waits for your yes' : `${n} suggestions wait for your yes`)
      : n === 1 ? 'Someone would like to be on the home page' : `${n} things wait for your yes`
  const admin = `${siteUrl()}/admin`
  return {
    to: address, subject, text: [`${subject}.`, '', ...lines, '', admin, ''].join('\n'),
    html: `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(subject)}</title></head><body style="font:400 15px/23px -apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#22151F">
<p>${esc(subject)}.</p>
${lines.map((l) => `<p>${esc(l)}</p>`).join('\n')}
<p><a href="${esc(admin)}">${esc(admin)}</a></p>
</body></html>
`,
  }
}
