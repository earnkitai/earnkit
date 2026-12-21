import type { Booking } from '../booking/machine'
import type { NotifyKind } from './templates'

export { NOTIFY_KINDS, noticeLine, type NotifyKind, type Audience } from './templates'

/**
 * The notification hook (Task 6). The store calls notify(kind, booking) after a transition commits, once per
 * transition. In Task 6 it does nothing: Task 9 replaces this file (same signature) with email, the bell
 * and kit.notifications. No X DMs in v7.1 (owner ruling).
 *
 * notify never throws and never blocks a transition: a failure is logged by class name only.
 */

type Hook = (kind: NotifyKind, booking: Booking) => Promise<void>
let hook: Hook | null = null

/** Tests only: observe (or break) notifications. null restores the no-op. */
export function setNotifyHook(h: Hook | null): void {
  hook = h
}

export async function notify(kind: NotifyKind, booking: Booking): Promise<void> {
  try {
    if (hook) await hook(kind, booking)
  } catch (e) {
    console.error(`notify: ${kind} failed ${e instanceof Error ? e.name : 'unknown'}`)
  }
}
