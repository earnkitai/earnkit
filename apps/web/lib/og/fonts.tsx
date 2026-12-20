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

/** Fonts for next/og ImageResponse (route must run on nodejs). Read once per process from assets/fonts. */
export function ogFonts(): Promise<OgFont[]> {
  cache ??= Promise.all(
    FILES.map(async ([name, file, weight]) => ({
      name,
      data: await readFile(join(process.cwd(), 'assets', 'fonts', file)),
      weight,
      style: 'normal' as const,
    })),
  ).catch((e) => {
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
