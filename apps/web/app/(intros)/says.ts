import { FIELD_LABEL, NEED_WORDS, hostOf, ONE_OF, type Field, type Meet, type Team, type Timing } from '../../lib/intro-terms';

/** Small sentences about the people of an intro. Never more than they told us. */
const capital = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
export const oneOf = (kind: Meet) => capital(ONE_OF[kind]);
/** Next to a link to their website. */
export const kindOf = (kind: Meet) => (kind === 'other' ? undefined : oneOf(kind));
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
export const needLine = (need: Field | null, timing: Timing | null) => !need || !timing ? '' : `${NEED_WORDS[need] ? `Needs ${NEED_WORDS[need]}. ` : ''}${WHEN[timing]}`;
export const buildsLine = (builds: Field, words: string | null) => (builds === 'other' ? (words ? `Builds: ${words}` : '') : `Builds ${NEED_WORDS[builds]}.`);
/** What someone makes in one line, once they confirmed it, and what they picked until then. */
export const makesLine = (p: { makes: string | null; builds: Field }, words: string | null) => (p.makes ? `Makes ${p.makes}.` : buildsLine(p.builds, words));
export const needsList = (needs: Field[], words: string | null) => needs.map((n) => (n === 'other' ? words ?? FIELD_LABEL.other : FIELD_LABEL[n])).join(', ') || 'Nothing right now';
