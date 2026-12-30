import { offUrl, readLink } from '../../../lib/intros/links'
import { stopEmails } from '../../../lib/intros/people'

export const dynamic = 'force-dynamic'

/**
 * /intro/off?l=<signed link>: "Stop these emails" under every email about intros. GET shows a page with one button and changes
 * nothing, as mail scanners open links by themselves. POST stops them: that button, or a mail program's own (RFC 8058, which
 * posts List-Unsubscribe=One-Click). Only an off link does it: any other opens somebody's intros and does not belong here.
 */
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function page(title: string, line: string, status: number, action: string | null = null) {
  const button = action
    ? `<form method="post" action="${esc(action)}"><button type="submit" style="border:0;cursor:pointer;background:#22151F;color:#fff;border-radius:999px;padding:15px 28px;font:600 16px/20px inherit;font-family:inherit">Stop these emails</button></form>`
    : ''
  return new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · EarnKit</title></head>` +
      `<body style="margin:0;background:#F4F0F3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#22151F">` +
      `<main style="max-width:480px;margin:18vh auto 0;padding:0 24px"><h1 style="font-size:29px;line-height:35px;letter-spacing:-.6px;font-weight:600;margin:0">${title}</h1>` +
      `<p style="color:#6B5A66;font-size:17px;line-height:26px;margin:12px 0 26px">${line}</p>${button}</main></body></html>`,
    // The address holds the link: it goes nowhere else.
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } },
  )
}
const BAD = () => page('This link doesn’t work', 'Try the one in your newest email from us.', 400)

function linkOf(request: Request) {
  const token = new URL(request.url).searchParams.get('l') ?? ''
  const link = readLink(token)
  return link?.kind === 'off' ? { token, link } : null
}

export async function GET(request: Request) {
  const l = linkOf(request)
  if (!l) return BAD()
  return page('Stop these emails?', 'We won’t introduce you to anyone after this. If you’ve paid us, we’ll still write about your money.', 200, offUrl(l.token).replace(/^https?:\/\/[^/]+/, ''))
}

export async function POST(request: Request) {
  const l = linkOf(request)
  if (!l) return BAD()
  try {
    await stopEmails({ link: l.link })
  } catch (e) {
    console.error(`intros: stop failed ${e instanceof Error ? e.name : 'unknown'}`)
    return page('That didn’t work', 'Please try again in a minute.', 500)
  }
  return page('Done. We’ve stopped.', 'You won’t get these emails any more. If you’ve paid us, we’ll still write about your money.', 200)
}
