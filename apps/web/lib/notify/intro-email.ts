import { INTRO_PRICE } from '../intro-terms'

/**
 * The emails of an intro (v8.1). One look: a strip of the city, one line, one thing to press. Tables and inline styles, one
 * banner, no web fonts, no tracking, a plain text part with the same words, and a footer that says why it came.
 * A button only opens a page: mail scanners open links by themselves, so nothing is ever decided by opening one.
 * needs is null when nobody said they need it (paired by hand): then no email claims so.
 */
export type EmailPerson = { name: string; role: string; photo: string | null }
export type IntroEmail = {
  subject: string
  /** What the inbox shows after the subject. */
  preview: string
  title: string
  body: string
  /** Six digits, large, and in one piece so that a double tap takes all of them. */
  code?: string
  people?: EmailPerson[]
  buttons?: { label: string; href: string }[]
  small?: string
  why: string
}

const INK = '#22151F'
const SOFT = '#6B5A66'
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const WHY_ASKED = 'You got this because you asked for an intro on EarnKit.'
const PRICE = `$${INTRO_PRICE}`
const BANKS = 'Banks usually take 5 to 10 business days.'
/** Names come from people: one line, without control or direction-changing characters, so none can break a subject or a header. */
const line = (s: string) => s.replace(/[\p{Cc}\s]+/gu, ' ').replace(/(?![\u200C\u200D])\p{Cf}/gu, '').trim()
const aOr = (who: string) => (who.startsWith('someone') ? who : `${/^[aeiou]/i.test(who) ? 'an' : 'a'} ${who}`)

/** To an address someone typed in the form. The code is in the subject too, so a notification is enough. */
export const confirmEmail = (o: { code: string; minutes: number }): IntroEmail => ({
  subject: `${o.code} is your EarnKit code`,
  preview: `It works for ${o.minutes} minutes.`,
  title: 'Here’s your code.',
  body: `Type it where you left off. It works for ${o.minutes} minutes.`,
  code: o.code,
  small: 'If this wasn’t you, you can ignore it.',
  why: 'You got this because someone typed this address on EarnKit.',
})

/** To the person someone would love to meet. */
export const askEmail = (o: { founder: EmailPerson; /** In their own words, once they confirmed them. */ makes?: string | null; needs: string | null; href: string }): IntroEmail => {
  const theirs = o.makes ? `${o.founder.name} makes ${o.makes}.` : null
  const body = o.needs ? `You said you need ${o.needs}. ${theirs ?? `${o.founder.name} builds that.`}` : theirs ? `${theirs} Have a look, and see if you’d like to meet.` : 'Have a look at what they build, and see if you’d like to meet.'
  return {
    subject: `${o.founder.name} would like to meet you`,
    preview: body,
    title: `${o.founder.name} would like to meet you.`,
    body,
    people: [o.founder],
    buttons: [{ label: 'Say yes or no', href: o.href }],
    small: `It’s free for you. ${o.founder.name} won’t know who you are unless you say yes.`,
    why: o.needs ? `You got this because you told EarnKit you need ${o.needs}.` : WHY_ASKED,
  }
}
/** To the founder, once that person said yes. No name: they see that once they have paid. who: one of ONE_OF. */
export const yesEmail = (o: { who: string; needs: string | null; href: string }): IntroEmail => {
  const body = o.needs ? `We found ${aOr(o.who)} who needs ${o.needs}, and they said yes.` : `We asked ${aOr(o.who)}, and they said yes.`
  return {
    subject: 'Someone would like to meet you',
    preview: body,
    title: 'Someone would like to meet you.',
    body,
    buttons: [{ label: 'See more', href: o.href }],
    small: 'Have a look first. You only pay if you want to meet them.',
    why: WHY_ASKED,
  }
}
/**
 * To both, together, so a reply reaches the other one. book: the founder's booking link, if they gave one. Both read it, so it
 * must hold no link that opens anything of either.
 */
export const meetEmail = (o: { founder: EmailPerson; person: EmailPerson; needs: string | null; book?: string }): IntroEmail => ({
  subject: `${o.founder.name}, meet ${o.person.name}`,
  preview: 'You both said yes. Say hello and pick a time.',
  title: `${o.founder.name}, meet ${o.person.name}.`,
  body: `${o.needs ? `${o.person.name} needs ${o.needs}, and ${o.founder.name} builds that.` : 'You both said yes to meeting.'} ${o.book ? 'Pick a time below, or reply all to say hello.' : 'Reply all to say hello and pick a time.'}`,
  people: [o.founder, o.person],
  buttons: o.book ? [{ label: `Pick a time with ${o.founder.name}`, href: o.book }] : [],
  why: 'You both got this because you both said yes to this intro on EarnKit.',
})
/** To a founder who paid and has not asked for the introduction yet: after a day (first), and once more. */
export const remindEmail = (o: { person: string; first: boolean; href: string; price?: string }): IntroEmail => ({
  subject: o.first ? `Ready to meet ${o.person}?` : `Still want to meet ${o.person}?`,
  preview: 'They said yes. We’ll introduce you whenever you’re ready.',
  title: o.first ? `Ready to meet ${o.person}?` : `Still want to meet ${o.person}?`,
  body: 'They said yes. We’ll introduce you both by email whenever you’re ready.',
  buttons: [{ label: 'Introduce us', href: o.href }],
  small: `Not the right person? You can have your ${o.price ?? PRICE} back instead.`,
  why: WHY_ASKED,
})
/** The same, when that person can't be reached any more. */
export const unreachableEmail = (o: { person: string; href: string; price?: string }): IntroEmail => ({
  subject: `You can have your ${o.price ?? PRICE} back`,
  preview: `We can’t reach ${o.person} any more, so we can’t introduce you.`,
  title: `You can have your ${o.price ?? PRICE} back.`,
  body: `Sorry, we can’t reach ${o.person} any more, so we can’t introduce you. All of your money can go back to your card.`,
  buttons: [{ label: 'Get it back', href: o.href }],
  why: WHY_ASKED,
})
/** To the founder, a while after the intro. */
export const didYouMeetEmail = (o: { person: string; met: string; not: string; price?: string }): IntroEmail => ({
  subject: `Did you and ${o.person} meet?`,
  preview: `If it didn’t happen, you can have your ${o.price ?? PRICE} back.`,
  title: `Did you and ${o.person} meet?`,
  body: `If it didn’t happen, you can have your ${o.price ?? PRICE} back. We check with ${o.person} first, which takes at most 3 days. If they say you met, we have a look ourselves.`,
  buttons: [{ label: 'We met', href: o.met }, { label: 'It didn’t happen', href: o.not }],
  why: WHY_ASKED,
})
/** To the person, once the founder said it didn't happen. Not a word about money, or about what the founder said. */
export const didYouTooEmail = (o: { founder: string; met: string; not: string }): IntroEmail => ({
  subject: `Did you and ${o.founder} meet?`,
  preview: 'We introduced you two. Did it happen?',
  title: `Did you and ${o.founder} meet?`,
  body: 'We introduced you two. Did it happen? Please tell us in the next two days.',
  buttons: [{ label: 'We met', href: o.met }, { label: 'It didn’t happen', href: o.not }],
  why: 'You got this because you said yes to this intro on EarnKit.',
})
/** Once Stripe took the refund. person: null when the money came too late, as that founder never learned who it was. */
export const refundEmail = (o: { person: string | null; href: string; price?: string }): IntroEmail => {
  const sorry = o.person ? `Sorry the meeting with ${o.person} didn’t happen.` : 'Your payment came after this intro had ended.'
  return {
    subject: `Your ${o.price ?? PRICE} is on its way back`,
    preview: sorry,
    title: `Your ${o.price ?? PRICE} is on its way back.`,
    body: `${sorry} The money goes to the card you paid with. ${BANKS}`,
    buttons: [{ label: 'Meet someone else', href: o.href }],
    why: WHY_ASKED,
  }
}
/** A payment we could not count went back: not the right amount, a second one, or undone already. No name, and no amount, as that may be what was wrong. */
export const returnedEmail = (o: { href?: string }): IntroEmail => ({
  subject: 'Your last payment is on its way back',
  preview: 'We couldn’t use it, so all of it goes back to your card.',
  title: 'Your last payment is on its way back.',
  body: `We couldn’t use it, so all of it goes back to your card. ${BANKS}`,
  buttons: o.href ? [{ label: 'See your intro', href: o.href }] : [],
  why: WHY_ASKED,
})

const face = (p: EmailPerson) =>
  p.photo
    ? `<img src="${esc(p.photo)}" width="56" height="56" alt="" style="display:block;border:0;width:56px;height:56px;border-radius:28px">`
    : `<div style="width:56px;height:56px;border-radius:28px;background:#F0C4AE;color:${INK};font:600 22px/56px ${SANS};text-align:center">${esc(([...p.name][0] ?? '').toUpperCase())}</div>`

const tidy = (m: IntroEmail): IntroEmail => ({
  ...m, subject: line(m.subject), preview: line(m.preview), title: line(m.title), body: line(m.body), small: m.small && line(m.small), why: line(m.why),
  people: m.people?.map((p) => ({ name: line(p.name), role: line(p.role), photo: p.photo })),
  buttons: m.buttons?.map((b) => ({ label: line(b.label), href: b.href })),
})
/** Keeps a mail program from showing the title again after the preview. */
const FILL = '&#847;&zwnj;&nbsp;'.repeat(60)

/** origin: where the banner lives. offUrl: the signed link that stops these emails; null for one that two people read. */
export function renderIntroEmail(email: IntroEmail, o: { origin: string; offUrl: string | null }): { subject: string; html: string; text: string } {
  const m = tidy(email)
  const people = (m.people ?? [])
    .map(
      (p, i) => `<tr><td width="72" style="padding:${i ? 14 : 0}px 0 0 0">${face(p)}</td><td valign="middle" style="padding:${i ? 14 : 0}px 0 0 0;font:600 17px/23px ${SANS};color:${INK}">${esc(p.name)}${p.role ? `<br><span style="font-weight:400;font-size:15px;color:${SOFT}">${esc(p.role)}</span>` : ''}</td></tr>`,
    )
    .join('')
  const buttons = (m.buttons ?? [])
    .map((b, i) => {
      const main = i === 0
      return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="left" style="margin:0 10px 10px 0"><tr><td bgcolor="${main ? INK : '#FFFFFF'}" style="border-radius:999px;border:1px solid ${main ? INK : '#CBBFC8'}"><a href="${esc(b.href)}" style="display:inline-block;padding:15px 28px;font:600 16px/20px ${SANS};color:${main ? '#FFFFFF' : INK};text-decoration:none;border-radius:999px">${esc(b.label)}</a></td></tr></table>`
    })
    .join('')
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(m.subject)}</title>
</head>
<body style="margin:0;padding:0;background:#F4F0F3;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(m.preview)}${FILL}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F4F0F3"><tr><td align="center" style="padding:28px 12px 36px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#FFFFFF;border-radius:24px;overflow:hidden">
<tr><td bgcolor="#5B4470" style="border-radius:24px 24px 0 0"><img src="${o.origin}/brand/email-banner.jpg" width="600" alt="EarnKit" style="display:block;border:0;width:100%;height:auto;border-radius:24px 24px 0 0;font:600 20px/60px ${SANS};color:#FFFFFF"></td></tr>
<tr><td style="padding:36px 32px 30px">
<h1 style="margin:0;font:600 29px/35px ${SANS};letter-spacing:-.6px;color:${INK}">${esc(m.title)}</h1>
<p style="margin:12px 0 0;font:400 17px/26px ${SANS};color:${INK}">${esc(m.body)}</p>
${m.code ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:26px"><tr><td align="center" bgcolor="#F4F0F3" style="border-radius:16px;padding:22px 12px;font:600 40px/48px ${SANS};letter-spacing:8px;color:${INK}"><span style="-webkit-user-select:all;user-select:all">${esc(m.code)}</span></td></tr></table>` : ''}
${people ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:26px">${people}</table>` : ''}
${buttons ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px"><tr><td>${buttons}</td></tr></table>` : ''}
${m.small ? `<p style="margin:${m.code ? 22 : 10}px 0 0;font:400 15px/22px ${SANS};color:${SOFT}">${esc(m.small)}</p>` : ''}
</td></tr></table>
<p style="max-width:536px;margin:22px auto 0;font:400 13px/20px ${SANS};color:${SOFT}">${esc(m.why)}${o.offUrl ? `<br><a href="${esc(o.offUrl)}" style="color:${SOFT};text-decoration:underline">Stop these emails</a>` : ''}</p>
</td></tr></table>
</body>
</html>
`
  const text = [
    m.title, '', m.body, ...(m.code ? ['', m.code] : []), ...(m.people?.length ? ['', ...m.people.map((p) => (p.role ? `${p.name}, ${p.role}` : p.name))] : []),
    ...(m.buttons?.length ? ['', ...m.buttons.map((b) => `${b.label}: ${b.href}`)] : []), ...(m.small ? ['', m.small] : []), '', '--', m.why, ...(o.offUrl ? [`Stop these emails: ${o.offUrl}`] : []), '',
  ].join('\n')
  return { subject: m.subject, html, text }
}
