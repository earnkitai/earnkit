import { ImageResponse } from 'next/og';
import { liveCreatorByHandle } from '../../../lib/creator';
import { offered, pageKind } from '../../../lib/creator-page';
import { introsOn } from '../../../lib/intros/base';
import { normaliseHandle } from '../../../lib/handle';
import { OgWordmark, ogFonts } from '../../../lib/og/fonts';
import { cityCard } from '../../../lib/og/city-card';
import { GLOW, avatarData } from '../../../lib/og/avatar';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = 'A creator open for paid posts on EarnKit';

type Card = { handle: string; avatar: string | null; lines: [string, string] };

/** What the card says. Someone who takes calls has a card about calls only, whatever else they do. */
const LINES: Record<ReturnType<typeof pageKind>, [string, string]> = {
  calls: ['Book a call', 'with me'],
  posts: ['Open for', 'paid posts'],
  calls_off: ['Find me on', 'EarnKit'],
};

async function liveCreator(raw: string): Promise<Card | null> {
  const handle = normaliseHandle(decodeURIComponent(raw));
  if (!handle) return null;
  const c = await liveCreatorByHandle(handle);
  return c && { handle: c.handle, avatar: c.avatarUrl, lines: LINES[pageKind(offered(c, !introsOn()))] };
}

export default async function Image({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  let card: Card | null = null;
  try {
    card = await liveCreator(handle);
  } catch (e) {
    console.error(`og: creator card ${e instanceof Error ? e.message : 'failed'}`);
  }
  // Not a live creator: the site card. No price on a card: the price is on the page, for a buyer (v7.4.1).
  if (!card) return cityCard('Get your launch seen on X.');

  const avatar = await avatarData(card.avatar);

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          position: 'relative',
          backgroundColor: '#0B0C0F',
          backgroundImage: GLOW,
          color: '#FFFFFF',
        }}
      >
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            border: '2px solid rgba(255,255,255,0.08)',
            display: 'flex',
          }}
        />
        <div style={{ position: 'absolute', left: 84, top: 78, display: 'flex', alignItems: 'center' }}>
          {avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatar} width={64} height={64} style={{ borderRadius: 32 }} alt="" />
          ) : (
            <div
              style={{
                width: 64,
                height: 64,
                borderRadius: 32,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundImage: 'linear-gradient(135deg, #8FA8FF, #B892FF)',
                fontFamily: 'Inter',
                fontWeight: 600,
                fontSize: 30,
                color: '#0B0C0F',
              }}
            >
              {card.handle.charAt(0).toUpperCase()}
            </div>
          )}
          <div style={{ display: 'flex', marginLeft: 22, fontFamily: 'Inter', fontWeight: 600, fontSize: 36 }}>{`@${card.handle}`}</div>
        </div>
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            position: 'absolute',
            left: 80,
            top: 232,
            fontFamily: 'Unbounded',
            fontWeight: 500,
            fontSize: 104,
            letterSpacing: '-0.05em',
            lineHeight: 1.08,
          }}
        >
          <div style={{ display: 'flex' }}>{card.lines[0]}</div>
          <div style={{ display: 'flex' }}>{card.lines[1]}</div>
        </div>
        <div style={{ position: 'absolute', right: 84, bottom: 66, display: 'flex' }}>
          <OgWordmark width={190} color="white" />
        </div>
      </div>
    ),
    { ...size, fonts: await ogFonts() },
  );
}
