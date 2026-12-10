/**
 * Brain v2.3: the record. A short, fixed account of the founder and the company, kept on the project
 * (`brain_projects.record`) so no bot fills a gap from memory: who the founder is, what the company is, the idea in
 * one sentence, who buys, and three links.
 *
 * A bot proposes a whole record with the event `record_set`. A proposal is a claim. `day` shows it in the brief
 * (`record_proposed`) and stamps it as shown. It becomes the record only by the founder's tap for the gate `record`,
 * in a later report than the one that proposed it, after a `day` reply showed that proposal. The tap consumes the
 * proposal: a yes is used once. A change goes the same way; each confirmation writes a `record_confirmed` event that
 * holds the new record and the one it replaced.
 *
 * Orders, the intake exit and every draft read the confirmed record only. With none confirmed the only order is
 * `record`. The idea given when the project was made is a raw note and is in no reply.
 *
 * Every value is one line of plain text: invisible, bidi and control characters are taken out; a field over its
 * size, a record over RECORD_MAX characters, and a value the secret scrubber would change are refused, never cut.
 * A refusal names the field and never repeats what was sent.
 */
import { scrubSecrets } from '../v5/secrets';
import { INVISIBLE } from './guards';
import { linkOf } from './materials';

export const RECORD_GATE = 'record';
export const RECORD_ORDER = 'record';
/** The whole record, all values together, at most. */
export const RECORD_MAX = 600;
/** The text fields and the longest each may be. */
export const RECORD_TEXT = { name: 60, about: 120, company: 120, idea: 160 } as const;
export const BUYER_MAX = 100;
export const BUYERS_MAX = 2;
/** The links and the hosts each may be on (any public host when empty). */
export const RECORD_LINKS = { site: [], x: ['x.com', 'twitter.com'], github: ['github.com'] } as const satisfies Record<string, readonly string[]>;
export const RECORD_FIELDS = [...Object.keys(RECORD_TEXT), 'buyers', ...Object.keys(RECORD_LINKS)] as readonly string[];

export type Rec = { name: string; about: string; company: string; idea: string; buyers: string[]; site?: string; x?: string; github?: string };
/** What the project keeps: the confirmed record with its date, and a proposal with the call that made it, its date and the date a day reply showed it. */
export type RecordKept = { confirmed?: { rec: Rec; on: string }; proposed?: { rec: Rec; call: string; on: string; shown?: string } };

export const RECORD_SHAPE = `record_set takes the whole record: ${RECORD_FIELDS.join(', ')}. buyers is 1 or ${BUYERS_MAX} lines; the links are optional`;
export const RECORD_TOO_LONG = `the record is over ${RECORD_MAX} characters in all: shorten it`;
export const KILLED_RECORD = 'this project is stopped: it takes no record';
export const NO_RECORD = 'the record is not confirmed: propose it with record_set, then report the founder\'s tap for the gate record';
export const NOT_SHOWN = 'no proposed record that a day reply showed: propose it with record_set, call day, ask the founder, then report his tap';
export const recordConfirmedLine = 'The record is confirmed.';
const badField = (field: string, max: number): string => `record_set needs ${field}: one line of plain text, at most ${max} characters, with nothing shaped like a key`;
const badLink = (field: string, hosts: readonly string[]): string => `record_set ${field}: an https link${hosts.length > 0 ? ` on ${hosts.join(' or ')}` : ' to a public host name'}, with no query`;

/** One line as it is kept, or null: a string, invisible and control characters out, spaces folded, 1 to `max` characters, nothing the secret scrubber would change. Pure. */
function line(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const out = v.replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (out === '' || out.length > max) return null;
  const scrubbed = scrubSecrets(out);
  return scrubbed.removed > 0 || scrubbed.value !== out ? null : out;
}

/** A `record_set` payload as the record it proposes, keys in one fixed order, or the first reason it is refused. Pure. */
export function readRec(p: Record<string, unknown>): { ok: true; rec: Rec } | { ok: false; reason: string } {
  const bad = (reason: string) => ({ ok: false as const, reason });
  if (Object.keys(p).some((k) => !RECORD_FIELDS.includes(k))) return bad(RECORD_SHAPE);
  const text: Record<string, string> = {};
  for (const [field, max] of Object.entries(RECORD_TEXT)) {
    const v = line(p[field], max);
    if (v === null) return bad(badField(field, max));
    text[field] = v;
  }
  if (!Array.isArray(p.buyers) || p.buyers.length < 1 || p.buyers.length > BUYERS_MAX) return bad(RECORD_SHAPE);
  const buyers = p.buyers.map((b) => line(b, BUYER_MAX));
  if (buyers.some((b) => b === null)) return bad(badField('buyers', BUYER_MAX));
  const links: Record<string, string> = {};
  for (const [field, hosts] of Object.entries(RECORD_LINKS) as [string, readonly string[]][]) {
    if (p[field] === undefined || p[field] === null || p[field] === '') continue;
    const link = linkOf(p[field]);
    if (!link || (hosts.length > 0 && !hosts.includes(link.host))) return bad(badLink(field, hosts));
    links[field] = link.url;
  }
  const rec = { ...text, buyers: buyers as string[], ...links } as Rec;
  return sizeOf(rec) > RECORD_MAX ? bad(RECORD_TOO_LONG) : { ok: true, rec };
}
/** The characters a record holds: its values, one after the other. Pure. */
export const sizeOf = (rec: Rec): number => Object.values(rec).flat().reduce((sum, v) => sum + String(v).length, 0);
const flat = (r: Rec | undefined): string => JSON.stringify(Object.entries(r ?? {}).sort(([a], [b]) => a.localeCompare(b)));
/** Whether two records are the same, whatever order their keys were stored in. Pure. */
export const sameRec = (a: Rec | undefined, b: Rec | undefined): boolean => flat(a) === flat(b);
/** The confirmed record of a project, or null. Pure. */
export const confirmedOf = (p: { record?: RecordKept | null }): Rec | null => p.record?.confirmed?.rec ?? null;
/** The proposal that waits for the founder's yes, or null. Pure. */
export const proposedOf = (p: { record?: RecordKept | null }): NonNullable<RecordKept['proposed']> | null => p.record?.proposed ?? null;
