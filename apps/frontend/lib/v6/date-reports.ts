/**
 * v3.8 G-B I F2 (`track_v2`): a builder's agent reports a wrong catalog date on a program (`track action report_date`).
 * The report is stored (`date_reports`), then checked against the program's official page with the official-page
 * reader: when the page holds the agent's quote word for word (whitespace folded) and the quote names the reported
 * date, an API row is written through programs-api's checked path (`writeReportedDate`); anything else (no quote on the
 * page, a blocked page, a date with no time, a curated file row) is kept for the operator, who reads it in the daily
 * digest. The page is data only: its text is searched for the quote, nothing from it is stored or echoed.
 * Design: docs/design-docs-and-implementation-plans/v3.8-g-b-i-f2-report-date.md.
 */
import { z } from 'zod';
import { sql } from '../v5/db';
import { getProgram } from '../v5/programs';
import { ProgramFile, type Program } from '../v5/program-file';
import { LIMITS, hit } from '../v5/rate-limit';
import { QUOTE_MAX, foldSpace, officialPageOf, quoteNamesDeadline, readOfficial, readOfficialPage, type PageReader } from '../v5/official-page';
import { writeReportedDate, type WriteDeps } from '../v5/programs-api';

export const DATE_FIELDS = ['ends_at', 'starts_at'] as const;

export const DateReportInput = z.object({
  action: z.literal('report_date'),
  program_id: z.string().trim().min(1).max(80),
  field: z.enum(DATE_FIELDS),
  date: z.string().trim().min(1).max(40),
  quote: z.string().trim().min(1).max(QUOTE_MAX),
  source_url: z.string().url().max(500).refine((u) => /^https:\/\//i.test(u), 'source_url: an https link'),
}).strict();
export type DateReport = z.infer<typeof DateReportInput>;

export type DateReported = { result: 'applied' | 'kept' | 'same'; note: string } | { refused: string };

/** The reported date: a date-time with its offset (writable), or a day alone (the operator sets the time). Pure. */
export function readReported(v: string): { iso: string; timed: boolean } | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = new Date(`${v}T12:00:00Z`);
    return Number.isNaN(d.getTime()) || !d.toISOString().startsWith(v) ? null : { iso: v, timed: false };
  }
  if (!z.iso.datetime({ offset: true }).safeParse(v).success) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : { iso: d.toISOString(), timed: true };
}

/** A month and day, or an ISO date, in a summary. */
const NAMES_DAY = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\d{4}-\d{2}-\d{2}/i;

/** Whether the catalog already gives that date (the same instant, or the same UTC day for a day alone). Pure. */
const sameDate = (current: string | null | undefined, r: { iso: string; timed: boolean }): boolean =>
  !!current && (r.timed ? Date.parse(current) === Date.parse(r.iso) : new Date(current).toISOString().startsWith(r.iso));

/**
 * Stores the report and settles it: `applied` (written), `same` (the catalog already says it) or `kept` (for the
 * operator, with why). `refused` for a program that is not in the catalog, a date that does not read, or the daily limit.
 */
export async function reportDate(owner: string, input: DateReport, deps: { now: Date; readPage?: PageReader; write?: WriteDeps }): Promise<DateReported> {
  const row = await getProgram(input.program_id);
  if (!row) return { refused: 'Nothing was reported: no catalog program by that id. A private row is the builder\'s own to edit.' };
  const reported = readReported(input.date);
  if (!reported) return { refused: 'Nothing was reported. date: an ISO date (2026-12-20) or a date-time with its offset.' };
  const { limit, windowSeconds } = LIMITS.dateReports;
  if (!(await hit(`dateReports:${owner}`, limit, windowSeconds, deps.now)).allowed) return { refused: 'Nothing was reported: the daily limit of date reports is spent.' };
  const settled = await settle(row.file, input, reported, deps);
  await sql()`INSERT INTO date_reports (owner, program_id, field, reported, quote, source_url, result, note, at)
    VALUES (${owner}, ${row.id}, ${input.field}, ${reported.iso}, ${input.quote}, ${input.source_url}, ${settled.result}, ${settled.note}, ${deps.now})`;
  return settled;
}

async function settle(file: Program, input: DateReport, reported: { iso: string; timed: boolean }, deps: { now: Date; readPage?: PageReader; write?: WriteDeps }): Promise<{ result: 'applied' | 'kept' | 'same'; note: string }> {
  const current = file[input.field] ?? null;
  if (sameDate(current, reported)) return { result: 'same', note: `The catalog already gives ${input.field} ${current}.` };
  const url = officialPageOf(file);
  let text: string;
  try {
    const page = await readOfficial(url, deps.readPage ?? readOfficialPage, file.title);
    if (page.kind === 'blocked') return { result: 'kept', note: `The official page ${url} blocked EarnKit's reader; kept for the operator.` };
    text = page.text;
  } catch {
    return { result: 'kept', note: `The official page ${url} did not load; kept for the operator.` };
  }
  const quote = foldSpace(input.quote);
  if (!text.includes(quote)) return { result: 'kept', note: `The official page ${url} does not hold the quote word for word; kept for the operator.` };
  if (!quoteNamesDeadline(quote, reported.timed ? reported.iso : `${reported.iso}T12:00:00Z`)) return { result: 'kept', note: 'The quote does not name the reported date; kept for the operator.' };
  if (!reported.timed) return { result: 'kept', note: 'The official page states the day; the operator sets its time and zone.' };
  // The summary is written by hand: one that names a day would be left saying the old one.
  if (NAMES_DAY.test(file.summary)) return { result: 'kept', note: 'The official page states it, and the summary names the old day; the operator updates both.' };
  const next = ProgramFile.safeParse({ ...file, [input.field]: reported.iso });
  if (!next.success) return { result: 'kept', note: `The corrected record does not pass the checks (${next.error.issues[0]?.path.join('.')}); kept for the operator.` };
  const w = await writeReportedDate(next.data, `${input.field} reported by a builder; the official page states it word for word`, { ...deps.write, now: deps.now });
  if ('result' in w) return { result: 'applied', note: `${input.field} is now ${reported.iso}: the official page states it word for word.` };
  return { result: 'kept', note: w.curated ? `A curated program (programs/${file.id}.json): the operator edits the file.` : `Not written (${w.problems.join('; ').slice(0, 200)}); kept for the operator.` };
}
