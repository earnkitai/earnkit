import { ImageResponse } from 'next/og';
import { receiptFor, type Receipt } from '../../../lib/booking/public';
import { money } from '../../../lib/money';
import { OgWordmark, ogFonts } from '../../../lib/og/fonts';
import { cityCard } from '../../../lib/og/city-card';
import { GLOW, avatarData } from '../../../lib/og/avatar';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const alt = 'A payout on EarnKit';

/**
 * The receipt card for a released booking (v7.3): "Paid $150", the creator's avatar and handle, "on EarnKit",
 * on the /u/[handle] card's glow. Anything else (an open offer, a booking in flight, a bad code) is the
 * site card: no offer details in a card.
 */
export default async function Image({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  let r: Receipt | null = null;
  try {
    r = await receiptFor(code);
  } catch (e) {
    console.error(`og: receipt card ${e instanceof Error ? e.message : 'failed'}`);
  }
  if (!r) return cityCard('Get your launch seen on X.');

  const avatar = await avatarData(r.creator.avatarUrl);
  const paid = `Paid ${money(r.paidCents)}`;
  const numSize = paid.length <= 10 ? 150 : paid.length <= 13 ? 124 : 100;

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
        <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, border: '2px solid rgba(255,255,255,0.08)', display: 'flex' }} />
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
              {r.creator.handle.charAt(0).toUpperCase()}
            </div>
          )}
          <div style={{ display: 'flex', marginLeft: 22, fontFamily: 'Inter', fontWeight: 600, fontSize: 36 }}>{`@${r.creator.handle}`}</div>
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
          {paid}
        </div>
        <div style={{ display: 'flex', position: 'absolute', left: 84, bottom: 62, fontFamily: 'Inter', fontWeight: 400, fontSize: 36, color: 'rgba(255,255,255,0.65)' }}>
          on EarnKit
        </div>
        <div style={{ position: 'absolute', right: 84, bottom: 66, display: 'flex' }}>
          <OgWordmark width={190} color="white" />
        </div>
      </div>
    ),
    { ...size, fonts: await ogFonts() },
  );
}
