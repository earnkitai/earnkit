/**
 * v3.9.3: a builder's agent asks EarnKit to add a program the catalog lacks (find with program_id and program_url).
 * The request is a `program_writes` row (action `request`, result `requested`, no program id; body `{ title, url }`;
 * reason `{title}: {url}`), so GET /api/programs/writes and the owner digest show it and no table is added. Nothing is
 * made from the URL: the owner adds the program from its official page (programs/README.md), never a guessed reward,
 * deadline or form. One row per URL; new requests are limited per owner a day (`LIMITS.programRequests`).
 */
import { sql } from './db';
import { cleanText } from './controls';
import { LIMITS, hit } from './rate-limit';
import { listOpenPrograms, type ProgramRow } from './programs';

export type RequestOutcome = { recorded: true } | { already: true } | { limited: number };

/** The URL as one request key: the parser's form (lower-case host, a bare host with its slash), any sign-in dropped. Pure. */
export function requestUrlOf(url: string): string {
  const u = new URL(url);
  u.username = '';
  u.password = '';
  return u.href;
}

/** Records the request for `title` at `url` from `owner`, once per URL; `limited` (seconds to wait) writes nothing. */
export async function requestProgram(owner: string, title: string, url: string, now: Date): Promise<RequestOutcome> {
  const db = sql();
  const href = requestUrlOf(url);
  const name = cleanText(title, 120);
  const [seen] = await db`SELECT 1 FROM program_writes WHERE action = 'request' AND body->>'url' = ${href} LIMIT 1`;
  if (seen) return { already: true };
  const { limit, windowSeconds } = LIMITS.programRequests;
  const h = await hit(`programRequests:${owner}`, limit, windowSeconds, now);
  if (!h.allowed) return { limited: h.retryAfter };
  await db`INSERT INTO program_writes (at, program_id, action, result, reason, body)
    SELECT ${now}, NULL, 'request', 'requested', ${`${name}: ${href}`}, ${db.json({ title: name, url: href })}
    WHERE NOT EXISTS (SELECT 1 FROM program_writes WHERE action = 'request' AND body->>'url' = ${href})`;
  return { recorded: true };
}

/** v3.9.4: a request still waiting for the owner's check, as its body holds it. */
export type PendingRequest = { title: string; url: string };

/** A request body as stored, read defensively: a title and a page that are strings, else null. Pure. */
const pendingOf = (body: unknown): PendingRequest | null => {
  const b = body as { title?: unknown; url?: unknown } | null;
  return b && typeof b.title === 'string' && typeof b.url === 'string' ? { title: b.title, url: b.url } : null;
};

/** v3.9.4 (review S4): how many of the newest pending requests a title lookup reads. */
export const PENDING_TITLE_SCAN = 200;

/**
 * v3.9.4: the pending request (`result = 'requested'`) for the page `url` (as `requestUrlOf` keys it), else one whose
 * title `sameTitle` accepts (a whole-title fold, never a word match); null when neither. Read only.
 *
 * Review S4: the title fold (`privateSlug`: NFKD, accents, punctuation) is not done in SQL, so the title lookup reads
 * only the newest `PENDING_TITLE_SCAN` pending requests (`ORDER BY at DESC`), never every request body on each miss. An
 * older request past that is still found by its page. No schema change; an index or a folded column is the next step
 * if requests ever pile up unread.
 */
export async function pendingRequest(url: string | undefined, sameTitle?: (title: string) => boolean): Promise<PendingRequest | null> {
  const db = sql();
  const href = url ? pageKey(url) : null;
  if (href) {
    const [r] = await db<{ body: unknown }[]>`SELECT body FROM program_writes
      WHERE action = 'request' AND result = 'requested' AND body->>'url' = ${href} ORDER BY id LIMIT 1`;
    const hit = r ? pendingOf(r.body) : null;
    if (hit) return hit;
  }
  if (!sameTitle) return null;
  const rows = await db<{ body: unknown }[]>`SELECT body FROM program_writes WHERE action = 'request' AND result = 'requested'
    ORDER BY at DESC, id DESC LIMIT ${PENDING_TITLE_SCAN}`;
  for (const r of rows) {
    const hit = pendingOf(r.body);
    if (hit && sameTitle(hit.title)) return hit;
  }
  return null;
}

/** A page as one request key, or null when it does not parse. Pure. */
export const pageKey = (u: string | null | undefined): string | null => {
  try {
    return u ? requestUrlOf(u) : null;
  } catch {
    return null;
  }
};

/** v3.9.3 (moved here in v3.9.4): the one open catalog program whose source or submission page is `url`, else null. */
export async function catalogAtPage(url: string, now: Date): Promise<ProgramRow | null> {
  const href = pageKey(url);
  if (!href) return null;
  const at = (await listOpenPrograms(now)).filter((r) => pageKey(r.file.source_url) === href || pageKey(r.file.submission_url) === href);
  return at.length === 1 ? at[0] : null;
}
