import { MailError, type OutgoingEmail } from '../notify/send'

/**
 * A mail service that lives in this process, for tests and local use (KIT_FAKE_MAIL=1, never in production). Nothing leaves this
 * computer. It keeps to Resend's rule that matters here: the same key sends once, and the same key with other words is refused.
 */
export const fakeMailOn = () => process.env.KIT_FAKE_MAIL === '1' && process.env.NODE_ENV !== 'production'

type State = {
  sent: OutgoingEmail[]
  /** What each key was used for. forget() is Resend a day later. */
  keys: Map<string, string>
  /** Runs before and after the email goes out. Throwing a MailError is a refusal, or no answer: before, nothing went; after, it did. */
  on: (when: 'before' | 'after', m: OutgoingEmail) => unknown
}
const fresh = (): State => ({ sent: [], keys: new Map(), on: () => {} })
// On globalThis: Next loads a module more than once, and every copy must see the same emails.
const held = globalThis as { kitFakeMail?: State }
export const fakeMail = {
  get state() { return (held.kitFakeMail ??= fresh()) },
  reset: () => void (held.kitFakeMail = fresh()),
  forget: () => held.kitFakeMail?.keys.clear(),
}

export async function fakeSend(m: OutgoingEmail): Promise<void> {
  const s = fakeMail.state
  await s.on('before', m)
  const { idempotencyKey: key, ...words } = m
  const before = s.keys.get(key)
  if (before !== undefined && before !== JSON.stringify(words)) throw new MailError(409, 'invalid_idempotent_request')
  if (before === undefined) {
    s.keys.set(key, JSON.stringify(words))
    s.sent = [...s.sent, m].slice(-200)
  }
  await s.on('after', m)
}
