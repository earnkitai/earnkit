/**
 * Brain v2.3: the one check every bot-supplied text passes before the founder reads it or another bot is given it.
 * Imports nothing, so any brain file may use it. guards.ts exports it again.
 */
/**
 * Brain v2.3: text a reader cannot see. Format characters (zero-width, bidi, tag characters, annotation marks),
 * private use, unassigned and lone surrogate code points, variation selectors, fillers that print as nothing, the
 * braille blank and the object replacement character. A bot's text that holds one is refused, never cleaned: what
 * the founder approves by sight must be all there is.
 */
export const HIDDEN = /[\p{Cf}\p{Co}\p{Cn}\p{Cs}͏ᅟᅠ឴឵᠋-᠏⠀ㅤ︀-️ﾠ￼\u{E0000}-\u{E0FFF}]/u;
/** More than 2 combining marks on one letter: text stacked to hide or to deface. */
export const STACKED = /\p{M}{3,}/u;
/** A bot's text in NFKC, or null when it holds hidden text or stacked marks. Control characters and line breaks are the caller's to judge. Pure. */
export function plainText(v: string): string | null {
  const s = v.normalize('NFKC');
  return HIDDEN.test(s) || STACKED.test(s) ? null : s;
}
/** The characters a text takes in a reply: quotes, backslashes and escapes count as they are sent. Pure. */
export const sentLength = (s: string): number => JSON.stringify(s).length - 2;
