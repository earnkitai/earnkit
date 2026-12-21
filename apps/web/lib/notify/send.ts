/**
 * Sending email through Resend (Task 9). The same pattern as the old app's owner mail
 * (apps/frontend/lib/v5/mail.ts resendMailer): POST https://api.resend.com/emails, a 10s timeout, no redirects,
 * an Idempotency-Key so a retried send never mails twice, and the address and the key are never logged.
 * This version also sends the HTML part and the List-Unsubscribe headers.
 */

export type OutgoingEmail = {
  to: string
  from: string
  subject: string
  html: string
  text: string
  headers: Record<string, string>
  idempotencyKey: string
}
export type EmailSender = (m: OutgoingEmail) => Promise<void>

const RESEND_URL = 'https://api.resend.com/emails'
const RESEND_TIMEOUT_MS = 10_000

/** A failed send: `status` is the HTTP status (0: no answer, a timeout or a network error). */
export class MailError extends Error {
  constructor(readonly status: number) {
    super(`Mail failed: ${status}`)
    this.name = 'MailError'
  }
}

export const resendSender =
  (apiKey: string, fetchFn: typeof fetch = fetch): EmailSender =>
  async (m) => {
    let res: Response
    try {
      res = await fetchFn(RESEND_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': m.idempotencyKey },
        body: JSON.stringify({ from: m.from, to: [m.to], subject: m.subject, html: m.html, text: m.text, headers: m.headers }),
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
        redirect: 'error',
      })
    } catch {
      throw new MailError(0)
    }
    if (!res.ok) throw new MailError(res.status)
  }

/**
 * The Resend key, or null: unset or blank, or the test fakes are on (KIT_FAKE_ESCROW or KIT_FIXTURE_X outside
 * production), so tests and local e2e never mail a real address.
 */
export function resendKey(env: Record<string, string | undefined> = process.env): string | null {
  const key = env.RESEND_API_KEY?.trim()
  if (!key) return null
  if (env.NODE_ENV !== 'production' && (env.KIT_FAKE_ESCROW === '1' || env.KIT_FIXTURE_X === '1')) return null
  return key
}
