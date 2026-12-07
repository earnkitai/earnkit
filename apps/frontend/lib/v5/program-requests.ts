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
