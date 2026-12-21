import { ImageResponse } from 'next/og';
import { OgWordmark, ogFonts } from './fonts';
import { SITE_CARD_SIZE } from '../site';

export { SITE_CARD_ALT, SITE_CARD_SIZE } from '../site';

// The site's .sky, scaled to the card.
const SKY = [
  'radial-gradient(ellipse 900px 560px at 10% 0%, #D3DEFF 0%, rgba(211,222,255,0) 62%)',
  'radial-gradient(ellipse 900px 600px at 95% 20%, #ECE0FF 0%, rgba(236,224,255,0) 62%)',
  'radial-gradient(ellipse 1100px 600px at 50% 115%, #D9F3E8 0%, rgba(217,243,232,0) 62%)',
].join(', ');

/** The site card: "Know your worth." on the sky, with the wordmark. */
export async function siteCard() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          backgroundColor: '#F6F7FB',
          backgroundImage: SKY,
          color: '#0F1115',
        }}
      >
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '72px 84px',
          }}
        >
          <OgWordmark width={210} />
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <div style={{ fontFamily: 'Unbounded', fontWeight: 500, fontSize: 112, letterSpacing: '-0.05em', lineHeight: 1 }}>
              Know your worth.
            </div>
            <div style={{ fontFamily: 'Inter', fontWeight: 400, fontSize: 36, color: '#565B68', marginTop: 34 }}>
              See what a post from you is worth, then get booked for it.
            </div>
          </div>
        </div>
      </div>
    ),
    { ...SITE_CARD_SIZE, fonts: await ogFonts() },
  );
}
