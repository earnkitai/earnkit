'use server'

import { refresh } from 'next/cache'
import { cookies } from 'next/headers'
import { notFound, redirect } from 'next/navigation'
import { SESSION_COOKIE } from '../../lib/auth/session'
import { sql } from '../../lib/db'
import { fake } from '../../lib/intros/fake-stripe'
import { ask } from '../../lib/intros/intro'
import { signLink } from '../../lib/intros/links'
import { sendNow } from '../../lib/intros/mail'
import { findMatches } from '../../lib/intros/match'
import { lookOfRow } from '../../lib/intros/people'
import { suggestPairs } from '../../lib/intros/suggest'
import { MET_DAYS, sweepIntros } from '../../lib/intros/sweep'
import { returnUrls } from '../../lib/intros/stripe'
import { arrived, forgetLinksHere } from '../../lib/intros/who'
import { testOn } from './on'

/** What the test pages do. Every one refuses where the fakes are off. */
function guard() {
  if (!testOn()) notFound()
}
async function nobody() {
  ;(await cookies()).delete(SESSION_COOKIE)
  await forgetLinksHere()
}

export async function beNobody() {
  guard()
  await nobody()
  redirect('/')
}
/** As if they had opened a link of ours: no X session. */
export async function be(form: FormData) {
  guard()
  const [p] = await sql`select id, email from intro_people where id = ${Number(form.get('id'))} and email is not null`
  if (!p) notFound()
  await nobody()
  await arrived(signLink({ kind: 'typed', personId: Number(p.id), email: p.email }))
  redirect('/intros')
}
/** What the hourly sweep and the owner do: look for matches, and say yes to each. */
export async function match() {
  guard()
  await findMatches()
  const owner = { xUserId: process.env.KIT_OWNER_X_IDS?.split(',')[0]?.trim() }
  const found = await sql`select i.code, f.name, f.photo_url, f.handle, f.site, f.makes, f.kind, f.builds, f.other from intros i join intro_people f on f.id = i.founder_id where i.state = 'found' order by i.id`
  for (const i of found) await ask(i.code, owner, lookOfRow(i))
  await sendNow()
  refresh()
}
/** What the sweep does once a day: the owner sees them on /admin. */
export async function suggest() {
  guard()
  await sql`delete from intro_ai where what = 'suggest'`
  await suggestPairs()
  refresh()
}
/** The introductions went out that much earlier; then the hourly sweep. */
export async function daysLater() {
  guard()
  await sql`update intro_emails set sent_at = sent_at - make_interval(days => ${MET_DAYS}) where kind = 'meet' and sent_at is not null`
  await sql`update intros set person_asked_at = person_asked_at - make_interval(days => ${MET_DAYS}) where refund_by = 'person'`
  await sweepIntros()
  refresh()
}
/** Stripe's page: paid, or left. */
export async function payPage(form: FormData) {
  guard()
  const page = fake.state.pages.get(String(form.get('id')))
  if (!page?.intro) notFound()
  const to = returnUrls(page.intro)
  if (form.get('do') !== 'pay') redirect(to.cancel)
  fake.pay(page.id)
  redirect(to.success)
}
