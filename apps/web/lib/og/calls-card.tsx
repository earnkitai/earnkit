import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import hero from '../../public/hero/hero.json';
import { SITE_CARD_SIZE } from '../site';
import { OgWordmark, ogFonts } from './fonts';

/** The home page's still, from apps/web or the repo root, like the fonts. */
async function still(): Promise<string> {
  const near = [join(process.cwd(), 'public', 'hero'), join(process.cwd(), 'apps', 'web', 'public', 'hero')];
  const dir = near.find((d) => existsSync(join(/*turbopackIgnore: true*/ d, hero.desktop.jpg))) ?? near[0];
  return `data:image/jpeg;base64,${(await readFile(join(/*turbopackIgnore: true*/ dir, hero.desktop.jpg))).toString('base64')}`;
}

/** The card of the calls home page: its headline over the city. */
export async function callsCard() {
  const [src, fonts] = await Promise.all([still(), ogFonts()]);
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', position: 'relative', color: '#fff' }}>
        {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
        <img src={src} width={1200} height={675} style={{ position: 'absolute', left: 0, top: -28 }} />
        <div style={{ position: 'absolute', left: 0, top: 0, width: 1200, height: 630, display: 'flex', backgroundImage: 'linear-gradient(rgba(38,24,74,.72), rgba(60,34,78,.55) 55%, rgba(60,34,78,0))' }} />
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', padding: '64px 76px' }}>
          <OgWordmark width={200} color="white" />
          <div style={{ fontFamily: 'Unbounded', fontWeight: 500, fontSize: 72, letterSpacing: '-0.045em', lineHeight: 1.12, marginTop: 58, width: 960 }}>
            What you&apos;ve built deserves to be seen.
          </div>
        </div>
      </div>
    ),
    { ...SITE_CARD_SIZE, fonts },
  );
}
