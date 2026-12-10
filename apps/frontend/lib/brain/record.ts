/**
 * Brain v2.3: the record. A short, fixed account of the founder and the company, kept on the project
 * (`brain_projects.record`) so no bot fills a gap from memory: who the founder is, what the company is, the idea in
 * one sentence, and who buys. It holds words only: the website is a material.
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
 * Every value is one line of plain text in NFKC. A value with hidden text (guards.ts HIDDEN), a field over its size,
 * a record over RECORD_MAX characters as sent, and a value the secret scrubber would change are refused, never cut
 * and never cleaned. The tap names the proposal's id, so a yes is for the version a day reply last showed.
 * A refusal names the field and never repeats what was sent.
 */
import { scrubSecrets } from '../v5/secrets';
import { createHash } from 'node:crypto';
import { plainText, sentLength } from './plain';

export const RECORD_GATE = 'record';
export const RECORD_ORDER = 'record';
/** The whole record, all values together, at most. */
export const RECORD_MAX = 600;
/** The text fields and the longest each may be. */
export const RECORD_TEXT = { name: 60, about: 120, company: 120, idea: 160 } as const;
export const BUYER_MAX = 100;
export const BUYERS_MAX = 2;
export const RECORD_FIELDS = [...Object.keys(RECORD_TEXT), 'buyers'] as readonly string[];
/** A proposal shown longer ago than this is shown again before a tap confirms it. */
export const SHOWN_DAYS = 14;

export type Rec = { name: string; about: string; company: string; idea: string; buyers: string[] };
/** What the project keeps: the confirmed record with its date, and a proposal with the call that made it, its date and the date a day reply showed it. */
export type RecordKept = { confirmed?: { rec: Rec; on: string }; proposed?: { rec: Rec; id: string; call: string; on: string; shown?: string } };

export const RECORD_SHAPE = `record_set takes the whole record: ${RECORD_FIELDS.join(', ')}. buyers is 1 or ${BUYERS_MAX} lines`;
export const RECORD_TOO_LONG = `the record is over ${RECORD_MAX} characters in all: shorten it`;
export const KILLED_RECORD = 'this project is stopped: it takes no record';
export const NO_RECORD = 'the record is not confirmed: propose it with record_set, then report the founder\'s tap for the gate record';
export const NOT_SHOWN = 'no proposed record that a day reply showed: propose it with record_set, call day, ask the founder, then report his tap';
export const WRONG_VERSION = 'the tap needs id: the id in brief.record_proposed of the latest day reply. Call day and show the founder that proposal';
export const SHOWN_LONG_AGO = `the proposal was shown more than ${SHOWN_DAYS} days ago: call day and show it to the founder again`;
export const recordConfirmedLine = 'The record is confirmed.';
const badField = (field: string, max: number): string => `record_set needs ${field}: one line of plain visible text, at most ${max} characters as sent, with nothing hidden and nothing shaped like a key`;

/**
 * One line as it is kept, or null: a string in NFKC with no hidden text (refused, never taken out), line breaks and
 * control characters as spaces, spaces folded, 1 to `max` characters as a reply sends them, and nothing the secret
 * scrubber would change. Pure.
 */
function line(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const plain = plainText(v);
  if (plain === null) return null;
  const out = plain.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (out === '' || sentLength(out) > max) return null;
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
  const rec = { ...text, buyers: buyers as string[] } as Rec;
  return sizeOf(rec) > RECORD_MAX ? bad(RECORD_TOO_LONG) : { ok: true, rec };
}
/** The characters a record's values take in a reply, one after the other: quotes and escapes count as sent. Pure. */
export const sizeOf = (rec: Rec): number => Object.values(rec).flat().reduce((sum, v) => sum + sentLength(String(v)), 0);
const flat = (r: Rec | undefined): string => JSON.stringify(Object.entries(r ?? {}).sort(([a], [b]) => a.localeCompare(b)));
/** The id of a proposal: a short hash of the record, so a tap names the version the founder was shown. Pure. */
export const recId = (rec: Rec): string => createHash('sha256').update(flat(rec)).digest('hex').slice(0, 8);
/** Whether two records are the same, whatever order their keys were stored in. Pure. */
export const sameRec = (a: Rec | undefined, b: Rec | undefined): boolean => flat(a) === flat(b);
/** The confirmed record of a project, or null. Pure. */
export const confirmedOf = (p: { record?: RecordKept | null }): Rec | null => p.record?.confirmed?.rec ?? null;
/** The proposal that waits for the founder's yes, or null. Pure. */
export const proposedOf = (p: { record?: RecordKept | null }): NonNullable<RecordKept['proposed']> | null => p.record?.proposed ?? null;
