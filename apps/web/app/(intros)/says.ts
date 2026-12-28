import { FIELD_LABEL, ONE_OF, type Field, type Meet, type Team, type Timing } from '../../lib/intro-terms';

/** Small sentences about the people of an intro. Never more than they told us. */
const capital = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
const small = (f: Field) => FIELD_LABEL[f].toLowerCase().replace(/^ai/, 'AI');
export const oneOf = (kind: Meet) => capital(ONE_OF[kind]);
export const hostOf = (site: string) => { try { return new URL(site).host.replace(/^www\./, ''); } catch { return ''; } };
export const dollars = (cents: number) => `$${cents % 100 ? (cents / 100).toFixed(2) : cents / 100}`;

/** "Startup founder at acme.com" */
export const roleOf = (kind: Meet, site: string) => (kind === 'other' ? hostOf(site) : `${oneOf(kind)} at ${hostOf(site)}`);
export function teamOf(kind: Meet, team: Team): string {
  if (team === 'solo') return 'Works alone';
  const size = { small: '2 to 10', medium: '11 to 50', large: 'more than 50' }[team];
  return kind === 'founders' || kind === 'crypto' ? `At a startup of ${size} people` : `In a team of ${size} people`;
}
const WHEN: Record<Timing, string> = { month: 'Choosing this month.', soon: 'Choosing soon.', looking: 'Just looking for now.' };
/** Their own words are not shown to the founder, so "something else" is left out. */
export const needLine = (need: Field | null, timing: Timing) => `${need && need !== 'other' ? `Needs ${small(need)}. ` : ''}${WHEN[timing]}`;
export const buildsLine = (builds: Field, words: string | null) => (builds === 'other' ? (words ? `Builds: ${words}` : '') : `Builds ${small(builds)}.`);
export const needsList = (needs: Field[], words: string | null) => needs.map((n) => (n === 'other' ? words ?? FIELD_LABEL.other : FIELD_LABEL[n])).join(', ') || 'Nothing right now';
