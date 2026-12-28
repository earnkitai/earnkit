/**
 * The emails of an intro (v8.1). One look: a strip of the city, one line, one thing to press. Tables and inline styles, one
 * banner, no web fonts, no tracking, a plain text part with the same words, and a footer that says why it came.
 * A button only opens a page: mail scanners open links by themselves, so nothing is ever decided by opening one.
 */
export type EmailPerson = { name: string; role: string; photo: string | null }
export type IntroEmail = {
  subject: string
  /** What the inbox shows after the subject. */
  preview: string
  title: string
  body: string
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

/** To the person someone would love to meet. */
export const askEmail = (o: { founder: EmailPerson; needs: string; href: string }): IntroEmail => ({
  subject: `${o.founder.name} would like to meet you`,
  preview: `You said you need ${o.needs}. ${o.founder.name} builds exactly that.`,
  title: `${o.founder.name} would like to meet you.`,
  body: `You said you need ${o.needs}. ${o.founder.name} builds exactly that.`,
  people: [o.founder],
  buttons: [{ label: 'Say yes or no', href: o.href }],
  small: `It’s free for you. ${o.founder.name} won’t know who you are unless you say yes.`,
  why: `You got this because you told EarnKit you need ${o.needs}.`,
})
/** To the founder, once that person said yes. No name: they see that once they have paid. */
export const yesEmail = (o: { who: string; needs: string; href: string }): IntroEmail => ({
  subject: 'Someone would like to meet you',
  preview: `We found ${/^[aeiou]/i.test(o.who) ? 'an' : 'a'} ${o.who} who needs ${o.needs}, and they said yes.`,
  title: 'Someone would like to meet you.',
  body: `We found ${/^[aeiou]/i.test(o.who) ? 'an' : 'a'} ${o.who} who needs ${o.needs}, and they said yes.`,
  buttons: [{ label: 'See more', href: o.href }],
  small: 'Have a look first. You only pay if you want to meet them.',
  why: WHY_ASKED,
})
/** To both, together, so a reply reaches the other one. book: the founder's booking link, if they gave one. */
export const meetEmail = (o: { founder: EmailPerson; person: EmailPerson; needs: string; book?: string }): IntroEmail => ({
  subject: `${o.founder.name}, meet ${o.person.name}`,
  preview: 'You both said yes. Say hello and pick a time.',
  title: `${o.founder.name}, meet ${o.person.name}.`,
  body: `${o.person.name} needs ${o.needs}, and ${o.founder.name} builds exactly that. ${o.book ? 'Pick a time below, or reply all to say hello.' : 'Reply all to say hello and pick a time.'}`,
  people: [o.founder, o.person],
  buttons: o.book ? [{ label: `Pick a time with ${o.founder.name}`, href: o.book }] : [],
  why: 'You both got this because you both said yes to this intro on EarnKit.',
})
/** To the founder, a while after the intro. */
export const didYouMeetEmail = (o: { person: string; met: string; not: string }): IntroEmail => ({
  subject: `Did you and ${o.person} meet?`,
  preview: 'If it didn’t happen, you get your $400 back.',
  title: `Did you and ${o.person} meet?`,
  body: 'If it didn’t happen, you get your $400 back.',
  buttons: [{ label: 'We met', href: o.met }, { label: 'It didn’t happen', href: o.not }],
  why: WHY_ASKED,
})
export const refundEmail = (o: { person: string; href: string }): IntroEmail => ({
  subject: 'Your $400 is on its way back',
  preview: `Sorry the meeting with ${o.person} didn’t happen.`,
  title: 'Your $400 is on its way back.',
  body: `Sorry the meeting with ${o.person} didn’t happen. The money goes to the card you paid with, usually within 5 to 10 working days.`,
  buttons: [{ label: 'Meet someone else', href: o.href }],
  why: WHY_ASKED,
})

const face = (p: EmailPerson) =>
  p.photo
    ? `<img src="${esc(p.photo)}" width="56" height="56" alt="" style="display:block;border:0;width:56px;height:56px;border-radius:28px">`
    : `<div style="width:56px;height:56px;border-radius:28px;background:#F0C4AE;color:${INK};font:600 22px/56px ${SANS};text-align:center">${esc(p.name.slice(0, 1).toUpperCase())}</div>`

/** origin: where the banner and the links in the footer live. offUrl: the signed link that stops these emails. */
export function renderIntroEmail(m: IntroEmail, o: { origin: string; offUrl: string }): { subject: string; html: string; text: string } {
  const people = (m.people ?? [])
    .map(
      (p, i) => `<tr><td width="72" style="padding:${i ? 14 : 0}px 0 0 0">${face(p)}</td><td valign="middle" style="padding:${i ? 14 : 0}px 0 0 0;font:600 17px/23px ${SANS};color:${INK}">${esc(p.name)}<br><span style="font-weight:400;font-size:15px;color:${SOFT}">${esc(p.role)}</span></td></tr>`,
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
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(m.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F4F0F3"><tr><td align="center" style="padding:28px 12px 36px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#FFFFFF;border-radius:24px;overflow:hidden">
<tr><td bgcolor="#5B4470" style="border-radius:24px 24px 0 0"><img src="${o.origin}/brand/email-banner.jpg" width="600" alt="EarnKit" style="display:block;border:0;width:100%;height:auto;border-radius:24px 24px 0 0;font:600 20px/60px ${SANS};color:#FFFFFF"></td></tr>
<tr><td style="padding:36px 32px 30px">
<h1 style="margin:0;font:600 29px/35px ${SANS};letter-spacing:-.6px;color:${INK}">${esc(m.title)}</h1>
<p style="margin:12px 0 0;font:400 17px/26px ${SANS};color:${INK}">${esc(m.body)}</p>
${people ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:26px">${people}</table>` : ''}
${buttons ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px"><tr><td>${buttons}</td></tr></table>` : ''}
${m.small ? `<p style="margin:10px 0 0;font:400 15px/22px ${SANS};color:${SOFT}">${esc(m.small)}</p>` : ''}
</td></tr></table>
<p style="max-width:536px;margin:22px auto 0;font:400 13px/20px ${SANS};color:${SOFT}">${esc(m.why)}<br><a href="${esc(o.offUrl)}" style="color:${SOFT};text-decoration:underline">Stop these emails</a></p>
</td></tr></table>
</body>
</html>
`
  const text = [m.title, '', m.body, ...(m.people ?? []).map((p) => `${p.name}, ${p.role}`), '', ...(m.buttons ?? []).map((b) => `${b.label}: ${b.href}`), ...(m.small ? ['', m.small] : []), '', '--', m.why, `Stop these emails: ${o.offUrl}`, ''].join('\n')
  return { subject: m.subject, html, text }
}
