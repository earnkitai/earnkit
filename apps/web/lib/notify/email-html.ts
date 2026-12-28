import type { Notice } from './copy'

/**
 * The branded booking email (Task 9): 600px, table-based, inline CSS, no web fonts (Unbounded falls back to
 * Helvetica), one image (the wordmark from earnkit.com/brand), every link on https://earnkit.com (no
 * shorteners, no tracking pixels, no rewriting), a plain-text part with the same facts, and a footer that
 * says why it came with a one-tap "Turn off booking emails" (also List-Unsubscribe and List-Unsubscribe-Post).
 */

export const EMAIL_FROM = 'EarnKit <bookings@earnkit.com>'
/** Emails always link to production, whatever site the sender runs on. */
export const EMAIL_ORIGIN = 'https://earnkit.com'
export const LOGO_URL = `${EMAIL_ORIGIN}/brand/earnkit-wordmark-ink-512.png`

const INK = '#0F1115'
const INK2 = '#565B68'
const INK3 = '#8B909C'
const BLUE = '#2563E4'
const GREEN = '#1F9D55'
const BG = '#F6F7FB'
const HAIR = '#E7E8EC'
const SANS = 'Inter,Helvetica,Arial,sans-serif'
const DISPLAY = 'Unbounded,Helvetica,Arial,sans-serif'

export type RenderedEmail = { subject: string; html: string; text: string; headers: Record<string, string> }

/**
 * handle: the recipient's X handle (null for the owner). offUrl: the signed turn-off link (null for the owner). typed: say that
 * the account gave us this address, and how to stop the emails: nobody has checked that the address is theirs (calls).
 */
export type Recipient = { handle: string | null; offUrl: string | null; typed?: boolean }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

export function renderEmail(n: Notice, to: Recipient): RenderedEmail {
  const href = `${EMAIL_ORIGIN}${n.path}`
  const why = to.handle && to.typed ? `You get this because @${to.handle} gave us this address on EarnKit. If that wasn't you, or you'd rather not get these, the link below stops them.` : to.handle ? `You get this because you're on EarnKit as @${to.handle}.` : "You get this because you're the EarnKit owner."
  const headers: Record<string, string> = {}
  if (to.offUrl) {
    headers['List-Unsubscribe'] = `<${to.offUrl}>`
    headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click'
  }

  const tick = n.paid
    ? `<td width="34" valign="middle" style="padding-right:10px"><div style="width:28px;height:28px;border-radius:14px;background:${GREEN};color:#ffffff;font:600 17px/28px ${SANS};text-align:center">&#10003;</div></td>`
    : ''
  const details = n.details
    .map(
      ([k, v], i) =>
        `<tr><td valign="top" style="padding:${i ? '10px' : '0'} 16px 0 0;font:400 14px/20px ${SANS};color:${INK3};white-space:nowrap;width:72px">${esc(k)}</td>` +
        `<td valign="top" style="padding:${i ? '10px' : '0'} 0 0 0;font:400 14px/20px ${SANS};color:${INK}">${esc(v)}</td></tr>`,
    )
    .join('')
  const off = to.offUrl
    ? `<a href="${esc(to.offUrl)}" style="color:${INK2};text-decoration:underline">Turn off booking emails</a><br>`
    : ''

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(n.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${BG};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(n.money)}. ${esc(n.headline)}.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BG}">
<tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
<tr><td style="padding:0 8px 20px 8px"><a href="${EMAIL_ORIGIN}" style="text-decoration:none"><img src="${LOGO_URL}" width="108" height="20" alt="EarnKit" style="display:block;border:0;width:108px;height:20px"></a></td></tr>
<tr><td style="background:#ffffff;border:1px solid ${HAIR};border-radius:20px;padding:32px 28px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${tick}<td valign="middle" style="font:500 34px/40px ${DISPLAY};letter-spacing:-1px;color:${n.paid ? GREEN : INK}">${esc(n.money)}</td></tr></table>
<p style="margin:12px 0 0 0;font:600 18px/26px ${SANS};color:${INK}">${esc(n.headline)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;background:${BG};border-radius:14px">
<tr><td style="padding:16px 18px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${details}</table></td></tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:26px"><tr>
<td align="center" bgcolor="${INK}" style="border-radius:999px"><a href="${href}" style="display:inline-block;padding:14px 28px;border-radius:999px;background:${INK};color:#ffffff;font:500 15px/20px ${SANS};text-decoration:none">${esc(n.cta)}</a></td>
</tr></table>
${n.note ? `<p style="margin:18px 0 0 0;font:400 14px/20px ${SANS};color:${INK2}">${esc(n.note)}</p>` : ''}
</td></tr>
<tr><td style="padding:22px 8px 0 8px;font:400 12.5px/19px ${SANS};color:${INK3}">
${esc(why)}<br>
${off}<a href="${EMAIL_ORIGIN}" style="color:${BLUE};text-decoration:none">EarnKit · earnkit.com</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`

  const text = [
    n.money,
    n.headline,
    '',
    ...n.details.map(([k, v]) => `${k}: ${v}`),
    '',
    `${n.cta}: ${href}`,
    ...(n.note ? ['', n.note] : []),
    '',
    '--',
    why,
    ...(to.offUrl ? [`Turn off booking emails: ${to.offUrl}`] : []),
    'EarnKit · earnkit.com',
    '',
  ].join('\n')

  return { subject: n.subject, html, text, headers }
}
