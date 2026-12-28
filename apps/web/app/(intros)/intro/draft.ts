import { isField, isMeet, MAX_NAME, MAX_OTHER, MAX_PICKS, MAX_SITE } from '../../../lib/intro-terms';
import type { PersonInput } from '../../../lib/intros/people';

/** What they answered so far, kept in this browser alone: over the way to X and back, and a reload. Gone after an hour, or once it is sent. */
export type Draft = Partial<PersonInput> & { /** A link filled some of it in, so they see it all before they send it. */ fromLink?: boolean };
const KEY = 'kit_intro_draft';
const HOUR_MS = 3600_000;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const list = <T,>(v: unknown, is: (x: unknown) => x is T) => (Array.isArray(v) ? v.filter(is).slice(0, MAX_PICKS) : undefined);

export function readDraft(now = Date.now()): Draft | null {
  try {
    const { at, d } = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { at: number; d: Record<string, any> };
    if (!(now - at < HOUR_MS)) return null;
    const o = d.other ?? {};
    return {
      kind: isMeet(d.kind) ? d.kind : null, meets: list(d.meets, isMeet), builds: isField(d.builds) ? d.builds : undefined, needs: list(d.needs, isField),
      other: { kind: text(o.kind, MAX_OTHER), meets: text(o.meets, MAX_OTHER), builds: text(o.builds, MAX_OTHER), needs: text(o.needs, MAX_OTHER) },
      site: text(d.site, MAX_SITE), email: text(d.email, 254), name: text(d.name, MAX_NAME), fromLink: d.fromLink === true,
    };
  } catch {
    return null;
  }
}
export function writeDraft(d: Draft | null, now = Date.now()): void {
  try {
    if (d) localStorage.setItem(KEY, JSON.stringify({ at: now, d }));
    else localStorage.removeItem(KEY);
  } catch { /* a browser that keeps nothing */ }
}
