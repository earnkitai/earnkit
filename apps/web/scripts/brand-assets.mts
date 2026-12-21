/**
 * Generates the brand kit in public/brand: logo SVGs and PNGs (ink and white),
 * the "Book me on EarnKit" badge (SVG with text as paths, plus a 2x PNG) and earnkit-brand.zip.
 * Also writes the favicons app/icon.svg and app/apple-icon.png.
 * Run: pnpm --filter web brand-assets. Commit the output.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import JSZip from 'jszip';
import satori from 'satori';
import { MARK_D, WORDMARK_D } from '../app/ui/Logo';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'brand');

const COLOURS = { ink: '#0F1115', white: '#FFFFFF' } as const;
type Colour = keyof typeof COLOURS;

const wordmarkSvg = (c: Colour) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="124" height="23" viewBox="0 0 124 23" fill="none"><path fill-rule="evenodd" clip-rule="evenodd" d="${WORDMARK_D}" fill="${COLOURS[c]}"/></svg>\n`;

const markSvg = (c: Colour) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="29" height="28" viewBox="0 0 29 28" fill="none">${MARK_D.map((d) => `<path d="${d}" fill="${COLOURS[c]}"/>`).join('')}</svg>\n`;

const png = (svg: string, width: number) =>
  new Resvg(svg, { fitTo: { mode: 'width', value: width }, background: 'rgba(0,0,0,0)' }).render().asPng();

type El = { type: string; props: Record<string, unknown> };
const el = (type: string, props: Record<string, unknown>): El => ({ type, props });

/** Black pill, white mark, "Book me on EarnKit". 36px tall. Text is converted to paths so it looks the same everywhere. */
async function badgeSvg(): Promise<string> {
  const inter = await readFile(join(root, 'assets', 'fonts', 'Inter-SemiBold.ttf'));
  const mark = `data:image/svg+xml;base64,${Buffer.from(markSvg('white')).toString('base64')}`;
  const node = el('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      height: 36,
      padding: '0 16px 0 13px',
      borderRadius: 18,
      background: '#000000',
      color: '#FFFFFF',
      fontFamily: 'Inter',
      fontWeight: 600,
      fontSize: 14,
      letterSpacing: '-0.005em',
    },
    children: [
      el('img', { src: mark, width: 17, height: 16, style: { marginRight: 8 } }),
      el('span', { children: 'Book me on EarnKit' }),
    ],
  });
  // Height is fixed; satori sizes the width to the content.
  const svg = await satori(node as never, { height: 36, fonts: [{ name: 'Inter', data: inter, weight: 600, style: 'normal' }] });
  return `${svg}\n`;
}

async function main() {
  await mkdir(out, { recursive: true });
  const files: Record<string, string | Buffer> = {};
  for (const c of ['ink', 'white'] as Colour[]) {
    const wm = wordmarkSvg(c);
    const mk = markSvg(c);
    files[`earnkit-wordmark-${c}.svg`] = wm;
    files[`earnkit-mark-${c}.svg`] = mk;
    for (const w of [512, 1024]) {
      files[`earnkit-wordmark-${c}-${w}.png`] = png(wm, w);
      files[`earnkit-mark-${c}-${w}.png`] = png(mk, w);
    }
  }
  const badge = await badgeSvg();
  files['badge.svg'] = badge;
  files['badge@2x.png'] = new Resvg(badge, { fitTo: { mode: 'zoom', value: 2 } }).render().asPng();

  const zip = new JSZip();
  const folder = zip.folder('earnkit-brand')!;
  for (const [name, body] of Object.entries(files)) folder.file(name, body);
  folder.file('README.txt', 'EarnKit brand kit\n\nColours: Ink #0F1115, Ink 2 #565B68, Ink 3 #8B909C, Green #1F8A5B, Sky #F6F7FB.\nType: Unbounded (titles and numbers), Inter (everything else).\nPlease don\'t recolour or stretch the logo.\n\nhttps://earnkit.com/brand\n');
  // Fixed dates keep the zip byte-identical between runs.
  const fixed = new Date('2026-12-21T00:00:00Z');
  zip.forEach((_p, f) => {
    f.date = fixed;
  });
  files['earnkit-brand.zip'] = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });

  for (const [name, body] of Object.entries(files)) await writeFile(join(out, name), body);

  // Favicons: white mark on an ink tile, readable on light and dark tabs.
  const tile = (size: number, radius: number) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64"><rect width="64" height="64" rx="${radius}" fill="${COLOURS.ink}"/><g transform="translate(14.5 15) scale(1.207)">${MARK_D.map((d) => `<path d="${d}" fill="#FFFFFF"/>`).join('')}</g></svg>\n`;
  await writeFile(join(root, 'app', 'icon.svg'), tile(64, 14));
  await writeFile(join(root, 'app', 'apple-icon.png'), new Resvg(tile(180, 0), { fitTo: { mode: 'width', value: 180 } }).render().asPng());
  console.log(`wrote ${Object.keys(files).length} files to public/brand, plus app/icon.svg and app/apple-icon.png`);
}

await main();
