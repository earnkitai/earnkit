import { ImageResponse } from 'next/og';
import { sql } from '../../../lib/db';
import { normaliseHandle } from '../../../lib/handle';
import { OgWordmark, ogFonts } from '../../../lib/og/fonts';
import { siteCard } from '../../../lib/og/site-card';
import { GLOW, avatarData } from '../../../lib/og/avatar';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = 'What a post from this creator is worth, on EarnKit';

type Card = { handle: string; post: number; avatar: string | null };

async function liveCreator(raw: string): Promise<Card | null> {
  const handle = normaliseHandle(decodeURIComponent(raw));
  if (!handle) return null;
  const [c] = await sql`
    select handle, price_post, avatar_url from creators
    where handle_lc = ${handle} and live = true and price_post is not null`;
  if (!c) return null;
  return { handle: c.handle as string, post: c.price_post as number, avatar: (c.avatar_url as string | null) ?? null };
}

export default async function Image({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params;
  let card: Card | null = null;
  try {
    card = await liveCreator(handle);
  } catch (e) {
    console.error(`og: creator card ${e instanceof Error ? e.message : 'failed'}`);
  }
  // Not a live creator: the site card. Never a made-up price.
  if (!card) return siteCard();

  const avatar = await avatarData(card.avatar);
  const price = `$${card.post.toLocaleString('en-US')}`;
  const numSize = price.length <= 5 ? 168 : price.length <= 7 ? 150 : 124;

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
            position: 'absolute',
            left: 78,
            top: 218,
            fontFamily: 'Unbounded',
            fontWeight: 500,
            fontSize: numSize,
            letterSpacing: '-0.05em',
            lineHeight: 1,
          }}
        >
          {price}
        </div>
        <div style={{ display: 'flex', position: 'absolute', left: 84, bottom: 62, fontFamily: 'Inter', fontWeight: 400, fontSize: 36, color: 'rgba(255,255,255,0.65)' }}>
          a post
        </div>
        <div style={{ position: 'absolute', right: 84, bottom: 66, display: 'flex' }}>
          <OgWordmark width={190} color="white" />
        </div>
      </div>
    ),
    { ...size, fonts: await ogFonts() },
  );
}
