import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MARK_D, WORDMARK_D } from '../../app/ui/Logo';

export type OgFont = { name: string; data: Buffer; weight: 400 | 500 | 600; style: 'normal' };

const FILES: [string, string, OgFont['weight']][] = [
  ['Unbounded', 'Unbounded-Medium.ttf', 500],
  ['Inter', 'Inter-Regular.ttf', 400],
  ['Inter', 'Inter-SemiBold.ttf', 600],
];

let cache: Promise<OgFont[]> | undefined;

/**
 * assets/fonts, whether the server runs from apps/web (next start, next dev) or the repo root.
 * Not relative to import.meta.url: in a Next build that points at the compiled chunk, not this file.
 * turbopackIgnore keeps the dynamic paths from tracing the whole project; the server runs from the repo, not standalone output.
 */
export function fontDir(cwd: string = process.cwd()): string {
  const candidates = [join(cwd, 'assets', 'fonts'), join(cwd, 'apps', 'web', 'assets', 'fonts')];
  const found = candidates.find((d) => existsSync(join(/*turbopackIgnore: true*/ d, FILES[0][1])));
  if (!found) throw new Error(`og fonts not found in ${candidates.join(' or ')}`);
  return found;
}

/** Fonts for next/og ImageResponse (route must run on nodejs). Read once per process from assets/fonts. */
export function ogFonts(): Promise<OgFont[]> {
  cache ??= Promise.resolve()
    .then(() => {
      const dir = fontDir();
      return Promise.all(
        FILES.map(async ([name, file, weight]) => ({
          name,
          data: await readFile(join(/*turbopackIgnore: true*/ dir, file)),
          weight,
          style: 'normal' as const,
        })),
      );
    })
    .catch((e) => {
      cache = undefined;
      throw e;
    });
  return cache;
}

/** The EarnKit wordmark for ImageResponse JSX. `width` sets the size; height follows the 124:23 ratio. */
export function OgWordmark({ width = 248, color = 'ink' }: { width?: number; color?: 'ink' | 'white' }) {
  return (
    <svg width={width} height={Math.round((width * 23) / 124)} viewBox="0 0 124 23" fill="none">
      <path fillRule="evenodd" clipRule="evenodd" d={WORDMARK_D} fill={color === 'white' ? '#FFFFFF' : '#0F1115'} />
    </svg>
  );
}

/** The EarnKit mark for ImageResponse JSX. */
export function OgMark({ width = 58, color = 'ink' }: { width?: number; color?: 'ink' | 'white' }) {
  return (
    <svg width={width} height={Math.round((width * 28) / 29)} viewBox="0 0 29 28" fill="none">
      {MARK_D.map((d) => (
        <path key={d.slice(0, 12)} d={d} fill={color === 'white' ? '#FFFFFF' : '#0F1115'} />
      ))}
    </svg>
  );
}
