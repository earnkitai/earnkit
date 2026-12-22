/**
 * Writes public/fixtures/<handle>.png: small portrait avatars for fixture mode only (KIT_FIXTURE_X=1 and
 * e2e seeds), so local pages and screenshots show photos without any external host. Deterministic.
 * Run: pnpm --filter web exec tsx scripts/fixture-avatars.mts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'fixtures');

// bg top, bg bottom, skin, hair, shirt, long hair
const PEOPLE: Record<string, [string, string, string, string, string, boolean]> = {
  maya_builds: ['#C9D6FF', '#E9DDFF', '#E8B894', '#2B1D16', '#3C5BD6', true],
  devtom: ['#D9F3E8', '#BFE3FF', '#F1C7A5', '#6B4A2B', '#1F2A37', false],
  ana_ships: ['#FFE1D2', '#FFD0E4', '#C98E6A', '#1B1210', '#1F8A5B', true],
  samokoro: ['#FFF1C9', '#FFD9B0', '#8D5A3B', '#141010', '#B4472E', false],
  leapark: ['#E3E0FF', '#CFE9FF', '#F3D2B5', '#3A2A20', '#7B61FF', true],
  ravi_ai: ['#D7F0FF', '#E0F7EC', '#B57A55', '#17110E', '#0F1115', false],
  locked_acct: ['#E6E8EE', '#D5D9E2', '#DDB696', '#5A4636', '#565B68', false],
  hidden_one: ['#F2E7FF', '#FFE8F0', '#EDC2A0', '#7A3E1F', '#2E6F95', true],
  new_voice: ['#E0F2E9', '#FFF0D6', '#D9A27E', '#3B2618', '#C2552D', false],
};

function svg([b1, b2, skin, hair, shirt, long]: (typeof PEOPLE)[string]): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${b1}"/><stop offset="1" stop-color="${b2}"/></linearGradient></defs>
  <rect width="200" height="200" fill="url(#bg)"/>
  ${long ? `<path d="M52 96c0-34 20-56 48-56s48 22 48 56v58H52z" fill="${hair}"/>` : ''}
  <path d="M30 200c4-38 32-58 70-58s66 20 70 58z" fill="${shirt}"/>
  <rect x="86" y="118" width="28" height="30" rx="12" fill="${skin}"/>
  <ellipse cx="100" cy="94" rx="32" ry="38" fill="${skin}"/>
  <path d="M66 90c0-26 14-42 34-42s36 14 36 40c-10-10-26-16-44-16-10 0-18 6-26 18z" fill="${hair}"/>
  <circle cx="88" cy="98" r="3" fill="#2A1E18"/><circle cx="112" cy="98" r="3" fill="#2A1E18"/>
  <path d="M90 114c6 5 14 5 20 0" stroke="#7A4A3A" stroke-width="3" fill="none" stroke-linecap="round"/>
</svg>`;
}

mkdirSync(OUT, { recursive: true });
for (const [handle, p] of Object.entries(PEOPLE)) {
  const png = new Resvg(svg(p), { fitTo: { mode: 'width', value: 200 } }).render().asPng();
  writeFileSync(join(OUT, `${handle}.png`), png);
}
console.log(`wrote ${Object.keys(PEOPLE).length} avatars to ${OUT}`);
