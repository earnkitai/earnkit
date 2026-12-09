/**
 * Builders sometimes paste a secret key into chat and the agent passes it on in a tool argument.
 * The /mcp route scrubs every `tools/call` body before the transport or a tool sees it, and the
 * reply to that call leads with SCRUB_LINE. A scrubbed value is never logged, stored or echoed.
 * Raw 64-hex strings are not matched: they collide with transaction hashes.
 */
import { readCapped as readCappedAt } from './http';

// `\b` fails after `_` (a key glued to an identifier); the edges are "not a letter or digit" instead.
const L = '(?<![A-Za-z0-9])';
const R = '(?![A-Za-z0-9])';
const g = (src: string) => new RegExp(src, 'g');

/** The secret shapes matched by a regex. PEM private keys are matched by a linear pass instead (scrubPem). */
export const SECRET_PATTERNS: RegExp[] = [
  // Stripe secret and restricted keys: 16+ characters with a digit, or 24+ characters (a legacy key can have no digit;
  // sk_test_fixtures is a name, not a key: the underscore ends its body at 8 characters.
  // Publishable pk_ keys are public by design and are left alone.
  g(`${L}(?:sk|rk)_(?:live|test)_(?:(?=[A-Za-z0-9]*\\d)[A-Za-z0-9]{16,}|[A-Za-z0-9]{24,})${R}`),
  g(`${L}whsec_[A-Za-z0-9]{16,}${R}`),
  // GitHub
  g(`${L}gh[opsur]_[A-Za-z0-9]{30,}${R}`),
  g(`${L}github_pat_[A-Za-z0-9_]{30,}(?![A-Za-z0-9_])`),
  // Anthropic (before OpenAI)
  g(`${L}sk-ant-[A-Za-z0-9_-]{20,}`),
  // OpenAI: project, service-account and admin keys, and legacy keys (letters and digits only), so a name
  // like sk-learn-tutorial-... never matches
  g(`${L}sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}`),
  g(`${L}sk-[A-Za-z0-9]{40,}`),
  // AWS access keys: long-term AKIA and temporary ASIA
  g(`${L}A(?:KIA|SIA)[0-9A-Z]{16}${R}`),
];

export const KEY_REMOVED = '[key removed]';

/** A PEM private key's body is at most this long (a 4096-bit RSA key is about 3,300 characters). */
export const PEM_MAX_BODY = 10_000;

/** What to do about a key pasted in chat. */
export const SCRUB_ROLL = 'If it was a live key, roll it now in that dashboard. Never paste keys in chat.';
export const SCRUB_LINE = `That looked like a secret key, so I removed it and saved nothing. ${SCRUB_ROLL}`;
/**
 * Brain v1 (D2 review): the line on a scrubbed `checkin`, `report` or `money` call. "Saved nothing" is the record
 * tool's line and is false for a report, whose other events were recorded. A refused call recorded nothing, so its
 * line stops after the first sentence.
 */
export const BRAIN_SCRUB_REMOVED = 'I removed something that looked like a secret key.';
export const BRAIN_SCRUB_LINE = `${BRAIN_SCRUB_REMOVED} The rest was recorded.`;

type Scrubbed = { value: unknown; removed: number };

const BEGIN = '-----BEGIN ';
const END = '-----END ';
const LABEL = /[A-Z ]{0,40}PRIVATE KEY-----/y;

/** The end of a `[A-Z ]{0,40}PRIVATE KEY-----` label starting at `at`, or -1. Bounded work. */
function labelEnd(s: string, at: number): number {
  LABEL.lastIndex = at;
  return LABEL.test(s) ? LABEL.lastIndex : -1;
}

/**
 * Each `-----BEGIN {label}PRIVATE KEY-----` with a `-----END {label}PRIVATE KEY-----` at most
 * PEM_MAX_BODY characters after it is replaced (the first END, as a lazy match would). O(n): the BEGIN walk only
 * moves forward, and one cached next valid END is recomputed only once the walk passes it, so every END is looked
 * at once. (A regex with a lazy body rescans from every BEGIN: many BEGINs with one END at the end are quadratic.)
 */
export function scrubPem(s: string): { value: string; removed: number } {
  if (!s.includes(BEGIN)) return { value: s, removed: 0 };
  let out = '';
  let last = 0;
  let pos = 0;
  let removed = 0;
  let endAt = -1; // the cached next valid END (-1: not looked for yet; Infinity: none left)
  let endStop = -1; // where that END's label ends
  const findEnd = (from: number) => {
    for (let at = from; ; ) {
      const e = s.indexOf(END, at);
      if (e < 0) {
        endAt = Infinity;
        return;
      }
      const stop = labelEnd(s, e + END.length);
      if (stop >= 0) {
        endAt = e;
        endStop = stop;
        return;
      }
      at = e + 1;
    }
  };
  for (;;) {
    const b = s.indexOf(BEGIN, pos);
    if (b < 0) break;
    const body = labelEnd(s, b + BEGIN.length);
    if (body < 0) {
      pos = b + 1;
      continue;
    }
    // Each search starts past the last END found, so the searches never overlap.
    if (endAt < body) findEnd(body);
    if (endAt === Infinity) break;
    if (endAt - body <= PEM_MAX_BODY) {
      out += s.slice(last, b) + KEY_REMOVED;
      removed += 1;
      last = pos = endStop;
    } else {
      pos = b + 1;
    }
  }
  return removed ? { value: out + s.slice(last), removed } : { value: s, removed: 0 };
}

function scrubString(s: string): Scrubbed {
  const pem = scrubPem(s);
  let removed = pem.removed;
  let value = pem.value;
  for (const p of SECRET_PATTERNS) {
    value = value.replace(p, () => {
      removed += 1;
      return KEY_REMOVED;
    });
  }
  return { value, removed };
}

/** The deepest tool arguments EarnKit walks (v6.1.7, B4): deeper ones are refused before any walk. */
export const MAX_ARG_DEPTH = 64;

/**
 * Whether `value` nests objects or arrays more than `max` levels deep. The walk never goes past `max + 1`
 * levels, so a 1 MB body of brackets cannot overflow the stack. Pure.
 */
export function tooDeep(value: unknown, max = MAX_ARG_DEPTH): boolean {
  const walk = (v: unknown, depth: number): boolean => {
    if (!v || typeof v !== 'object') return false;
    if (depth >= max) return true;
    for (const x of Array.isArray(v) ? v : Object.values(v)) if (walk(x, depth + 1)) return true;
    return false;
  };
  return walk(value, 0);
}

/**
 * Each match in every string (walking objects and arrays) replaced by `[key removed]`; `removed` counts every
 * match. Every string is scanned, whatever its length (the route caps the body at MAX_MCP_BODY_BYTES). The walk
 * stops at MAX_ARG_DEPTH levels: anything deeper is left as is, and the route refuses such a call before a tool
 * sees it (tooDeep). Pure.
 */
export function scrubSecrets(value: unknown, depth = 0): Scrubbed {
  if (typeof value === 'string') return scrubString(value);
  if (depth >= MAX_ARG_DEPTH) return { value, removed: 0 };
  if (Array.isArray(value)) {
    let removed = 0;
    const out = value.map((v) => {
      const r = scrubSecrets(v, depth + 1);
      removed += r.removed;
      return r.value;
    });
    return { value: removed ? out : value, removed };
  }
  if (value && typeof value === 'object') {
    let removed = 0;
    // Object.fromEntries defines own properties, so a `__proto__` argument key survives.
    const out = Object.fromEntries(
      Object.entries(value).map(([k, v]) => {
        const r = scrubSecrets(v, depth + 1);
        removed += r.removed;
        return [k, r.value];
      }),
    );
    return { value: removed ? out : value, removed };
  }
  return { value, removed: 0 };
}

/** Whether a string holds a secret key, or the placeholder the route swapped one for (v6.1.7, B9). Pure. */
export const looksSecret = (s: string): boolean => s.includes(KEY_REMOVED) || scrubString(s).removed > 0;

/** The largest POST body /mcp reads. */
export const MAX_MCP_BODY_BYTES = 1_000_000;

/** The 413 answer to a body over MAX_MCP_BODY_BYTES, JSON-RPC shaped. */
export const BODY_TOO_LARGE = {
  jsonrpc: '2.0',
  error: { code: -32600, message: 'Request too large: EarnKit reads at most 1 MB per request.' },
  id: null,
} as const;

/** The most time /mcp waits for a request body (L19-10): past it, BodyTimeoutError and a 408. */
export const MCP_BODY_TIMEOUT_MS = 5_000;

/** The request body as text, or null once it passes `max` bytes (http.ts readCapped); throws BodyTimeoutError past `timeoutMs`. */
export const readCapped = (request: Request, max = MAX_MCP_BODY_BYTES, timeoutMs = MCP_BODY_TIMEOUT_MS) => readCappedAt(request, max, timeoutMs);

type Id = string | number;

/**
 * A POSTed MCP body (one JSON-RPC message or a batch) with each `tools/call`'s `params.arguments` scrubbed.
 * Nothing else is touched (unchanged messages are the same objects). `ids` are the scrubbed calls' JSON-RPC
 * ids, so their replies get SCRUB_LINE; `tools` is the tool each of those calls named, by id. Pure.
 */
export function scrubToolCalls(body: unknown): { body: unknown; removed: number; ids: Set<Id>; tools: Map<Id, string> } {
  const ids = new Set<Id>();
  const tools = new Map<Id, string>();
  let removed = 0;
  const one = (m: unknown): unknown => {
    const msg = m as { id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown } };
    if (!msg || typeof msg !== 'object' || msg.method !== 'tools/call' || !msg.params || typeof msg.params !== 'object') return m;
    const r = scrubSecrets(msg.params.arguments);
    if (!r.removed) return m;
    removed += r.removed;
    if (typeof msg.id === 'string' || typeof msg.id === 'number') {
      ids.add(msg.id);
      if (typeof msg.params.name === 'string') tools.set(msg.id, msg.params.name);
    }
    return { ...msg, params: { ...msg.params, arguments: r.value } };
  };
  const out = Array.isArray(body) ? body.map(one) : one(body);
  return removed ? { body: out, removed, ids, tools } : { body, removed: 0, ids, tools };
}

/**
 * One JSON-RPC reply to a scrubbed call: the first text content carries SCRUB_LINE. A JSON object text
 * (every successful tool reply, mcp.ts run) gets it as a top-level `scrub_note`, and and at the start of `show_to_builder`, followed by
 * a blank line, wherever the reply has one; the easy reply stays last. Any other text (an error line) is prefixed with
 * SCRUB_LINE and a blank line. A JSON-RPC error (no result) is returned as is. `brain`: the call was to a brain
 * tool, whose line is BRAIN_SCRUB_REMOVED, or BRAIN_SCRUB_LINE when the reply is a report that recorded something
 * (`brainRecorded`), with no "Saved" case. Pure.
 */
const withShowLine = (r: Record<string, unknown>, line: string, brain: boolean) => {
  const show = r.show_to_builder;
  const out: Record<string, unknown> = { scrub_note: line, ...r };
  // A record set that saved the rest opens with its own "Saved n facts" line, which already names the key (v6.1.8 N1, v6.1.16 L26-7).
  if (typeof show === 'string') out.show_to_builder = !brain && /^Saved \d/.test(show) ? `${show}\n\n${SCRUB_ROLL}` : show ? `${line}\n\n${show}` : line;
  return out;
};
/**
 * Whether a brain tool's reply says something was recorded: a `report` that was not refused, is not the replay of a
 * report already taken, and stored at least one event or closed a run. Nothing else a brain tool answers (money,
 * checkin, reference_for, help, a report whose events were all rejected) recorded "the rest". Pure.
 */
export function brainRecorded(tool: string, isError: boolean, text: string | undefined): boolean {
  if (tool !== 'report' || isError || text === undefined) return false;
  let r: { already_reported?: unknown; run_open?: unknown; run_id?: unknown; outcome?: unknown; events?: unknown };
  try {
    r = JSON.parse(text) as typeof r;
  } catch {
    return false;
  }
  if (!r || typeof r !== 'object' || Array.isArray(r) || r.already_reported === true) return false;
  const stored = Array.isArray(r.events) && r.events.some((e) => (e as { result?: unknown } | null)?.result === 'stored');
  const closed = typeof r.run_id === 'string' && typeof r.outcome === 'string' && r.outcome !== '' && r.run_open !== true;
  return stored || closed;
}
/** `brain`: the brain tool the call named (`report`, `checkin`, `money`), or false for any other call. */
export function withScrubNote(message: unknown, brain: string | false = false): unknown {
  const m = message as { result?: { isError?: unknown; content?: { type?: string; text?: unknown }[] } };
  if (!m || typeof m !== 'object' || !m.result || !Array.isArray(m.result.content)) return message;
  const at = m.result.content.findIndex((c) => c?.type === 'text' && typeof c.text === 'string');
  const first = at < 0 ? undefined : (m.result.content[at].text as string);
  const line = brain === false ? SCRUB_LINE : brainRecorded(brain, m.result.isError === true, first) ? BRAIN_SCRUB_LINE : BRAIN_SCRUB_REMOVED;
  if (at < 0) return { ...m, result: { ...m.result, content: [{ type: 'text', text: line }, ...m.result.content] } };
  const c = m.result.content[at] as { type: string; text: string };
  let text: string;
  try {
    const parsed = JSON.parse(c.text) as unknown;
    text =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? JSON.stringify(withShowLine(parsed as Record<string, unknown>, line, brain !== false))
        : `${line}\n\n${c.text}`;
  } catch {
    text = `${line}\n\n${c.text}`;
  }
  const content = m.result.content.map((x, i) => (i === at ? { ...c, text } : x));
  return { ...m, result: { ...m.result, content } };
}

/**
 * The transport's response with SCRUB_LINE on each scrubbed call's reply (by id). The hosted transport
 * answers in plain JSON (enableJsonResponse), so the reply is rewritten. A
 * response that isn't a 200 JSON body passes through (the call itself was still scrubbed). `brain`: the ids of the
 * scrubbed calls that went to a brain tool, each with the tool it named, whose replies get the brain's line instead.
 */
export async function withScrubNotes(response: Response, ids: Set<Id>, brain: ReadonlyMap<Id, string> = new Map()): Promise<Response> {
  if (ids.size === 0 || response.status !== 200 || !/application\/json/i.test(response.headers.get('content-type') ?? '')) return response;
  const parsed = (await response.json()) as unknown;
  const one = (m: unknown) => {
    const id = (m as { id?: unknown })?.id;
    return (typeof id === 'string' || typeof id === 'number') && ids.has(id) ? withScrubNote(m, brain.get(id) ?? false) : m;
  };
  const body = Array.isArray(parsed) ? parsed.map(one) : one(parsed);
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(JSON.stringify(body), { status: 200, headers });
}
