import { offTokenValid, turnOffEmails } from '../../../lib/notify'

export const dynamic = 'force-dynamic'

/**
 * /email/off?u=<x id>&t=<signed token>: "Turn off booking emails" (Task 9, fix round 1).
 * GET (the footer link) only shows a confirm page whose button POSTs back here, so a mail scanner that
 * prefetches links changes nothing. POST turns booking emails off when the token is that person's: the
 * button, or RFC 8058 one-click from the List-Unsubscribe-Post header. The bell keeps every item; Home can
 * turn emails back on.
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function page(title: string, line: string, status: number, action: string | null = null) {
  const button = action
    ? `<form method="post" action="${esc(action)}"><button type="submit" style="border:0;cursor:pointer;background:#0F1115;color:#fff;border-radius:999px;padding:12px 22px;font:inherit;font-size:15px">Turn off booking emails</button></form>`
    : `<a href="/home" style="display:inline-block;background:#0F1115;color:#fff;border-radius:999px;padding:12px 22px;text-decoration:none;font-size:15px">Open Home</a>`
  return new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · EarnKit</title></head>` +
      `<body style="margin:0;background:#F6F7FB;font-family:Inter,Helvetica,Arial,sans-serif;color:#0F1115">` +
      `<main style="max-width:480px;margin:18vh auto 0;padding:0 24px"><h1 style="font-size:26px;font-weight:600;margin:0">${title}</h1>` +
      `<p style="color:#565B68;font-size:15px;line-height:1.5;margin:12px 0 22px">${line}</p>${button}</main></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )
}

const params = (request: Request) => {
  const url = new URL(request.url)
  return { u: url.searchParams.get('u') ?? '', t: url.searchParams.get('t') ?? '' }
}

/** True when the token is u's (checked without changing anything). */
function tokenOk(u: string, t: string): boolean {
  try {
    return offTokenValid(u, t)
  } catch {
    return false
  }
}

export async function GET(request: Request) {
  const { u, t } = params(request)
  if (!tokenOk(u, t)) return page("This link doesn't work", 'Sign in and turn booking emails off on your page instead.', 400)
  const action = `/email/off?u=${encodeURIComponent(u)}&t=${encodeURIComponent(t)}`
  return page('Turn off booking emails?', "You'll still see every booking in the bell on EarnKit. You can turn emails back on, on your page.", 200, action)
}

export async function POST(request: Request) {
  const { u, t } = params(request)
  let ok = false
  try {
    ok = await turnOffEmails(u, t)
  } catch (e) {
    console.error(`email off: failed ${e instanceof Error ? e.name : 'unknown'}`)
  }
  if (!ok) return page("This link doesn't work", 'Sign in and turn booking emails off on your page instead.', 400)
  return page('Booking emails are off', "You'll still see every booking in the bell on EarnKit. Turn emails back on, on your page.", 200)
}
