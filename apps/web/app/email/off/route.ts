import { turnOffEmails } from '../../../lib/notify'

export const dynamic = 'force-dynamic'

/**
 * /email/off?u=<x id>&t=<signed token>: "Turn off booking emails" (Task 9). GET is the footer link (one tap);
 * POST is RFC 8058 one-click from the List-Unsubscribe-Post header. Both turn booking emails off for that
 * person only when the token is theirs. The bell keeps every item; Home can turn emails back on.
 */

const page = (title: string, line: string, status: number) =>
  new Response(
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · EarnKit</title></head>` +
      `<body style="margin:0;background:#F6F7FB;font-family:Inter,Helvetica,Arial,sans-serif;color:#0F1115">` +
      `<main style="max-width:480px;margin:18vh auto 0;padding:0 24px"><h1 style="font-size:26px;font-weight:600;margin:0">${title}</h1>` +
      `<p style="color:#565B68;font-size:15px;line-height:1.5;margin:12px 0 22px">${line}</p>` +
      `<a href="/home" style="display:inline-block;background:#0F1115;color:#fff;border-radius:999px;padding:12px 22px;text-decoration:none;font-size:15px">Open Home</a></main></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )

async function off(request: Request): Promise<boolean> {
  const url = new URL(request.url)
  try {
    return await turnOffEmails(url.searchParams.get('u') ?? '', url.searchParams.get('t') ?? '')
  } catch (e) {
    console.error(`email off: failed ${e instanceof Error ? e.name : 'unknown'}`)
    return false
  }
}

export async function GET(request: Request) {
  if (!(await off(request))) return page("This link doesn't work", 'Turn booking emails off in Home instead.', 400)
  return page('Booking emails are off', "You'll still see every booking in the bell on EarnKit. Turn emails back on in Home.", 200)
}

export async function POST(request: Request) {
  const ok = await off(request)
  return new Response(ok ? 'Booking emails are off.' : 'Bad link.', { status: ok ? 200 : 400, headers: { 'Cache-Control': 'no-store' } })
}
