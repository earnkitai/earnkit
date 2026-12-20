import { DownloadSimple } from '@phosphor-icons/react/dist/ssr';
import { Nav } from '../ui/Nav';
import { Footer } from '../ui/Footer';
import { Mark, Wordmark } from '../ui/Logo';
import { CopyButton } from '../ui/CopyButton';
import { getSignedInNav } from '../../lib/auth/session';
import { pageMeta } from '../../lib/meta';

export const dynamic = 'force-dynamic';
export const metadata = pageMeta('Brand kit', 'The EarnKit logo, colours, type and the "Book me on EarnKit" badge.');

const BADGE_SNIPPET =
  '<a href="https://earnkit.com/@HANDLE"><img src="https://earnkit.com/brand/badge.svg" alt="Book me on EarnKit" height="36"></a>';

const COLOURS = [
  { name: 'Ink', hex: '#0F1115' },
  { name: 'Ink 2', hex: '#565B68' },
  { name: 'Ink 3', hex: '#8B909C' },
  { name: 'Green', hex: '#1F8A5B' },
  { name: 'Sky', hex: '#F6F7FB' },
];

const ASSETS = [
  { label: 'Wordmark', file: 'earnkit-wordmark', kind: 'wordmark' as const },
  { label: 'Mark', file: 'earnkit-mark', kind: 'mark' as const },
];

function Asset({ label, file, kind, tone }: { label: string; file: string; kind: 'wordmark' | 'mark'; tone: 'ink' | 'white' }) {
  const colour = tone === 'ink' ? 'var(--ink)' : '#fff';
  return (
    <div className="asset">
      <div className={`stage ${tone === 'ink' ? 'light' : 'dark'}`} style={{ color: colour }}>
        {kind === 'wordmark' ? <Wordmark width={172} height={32} decorative /> : <Mark className="bmark" />}
      </div>
      <div className="meta">
        <span>
          {label}, {tone === 'ink' ? 'ink' : 'white'}
        </span>
        <span className="dl">
          <a href={`/brand/${file}-${tone}.svg`} download>SVG</a>
          <a href={`/brand/${file}-${tone}-1024.png`} download>PNG</a>
        </span>
      </div>
    </div>
  );
}

export default async function BrandPage() {
  const signedIn = await getSignedInNav();
  return (
    <div className="sky page">
      <Nav signedIn={signedIn} />
      <main className="cpage">
        <div className="cwrap one">
          <article className="prose">
            <h1 className="ext">Brand kit</h1>
            <p className="lede">The logo, colours and a badge for your bio or site.</p>

            <section id="logo" aria-labelledby="logo-h">
              <h2 className="ext" id="logo-h">Logo</h2>
              <div className="cgrid">
                {ASSETS.flatMap((a) =>
                  (['ink', 'white'] as const).map((tone) => <Asset key={a.file + tone} {...a} tone={tone} />),
                )}
              </div>
              <p className="fnt" style={{ fontSize: 13.5, marginTop: 14 }}>
                Please don&apos;t recolour or stretch the logo.
              </p>
            </section>

            <section id="badge" aria-labelledby="badge-h">
              <h2 className="ext" id="badge-h">Book me on EarnKit</h2>
              <p>Put it in your bio or on your site. Swap HANDLE for your X handle.</p>
              <div className="badgebox" style={{ marginTop: 16 }}>
                <div className="stage">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src="/brand/badge.svg" alt="Book me on EarnKit" height={36} />
                </div>
                <div className="snippet">
                  <code>{BADGE_SNIPPET}</code>
                  <CopyButton text={BADGE_SNIPPET} />
                </div>
              </div>
            </section>

            <section id="colours" aria-labelledby="colours-h">
              <h2 className="ext" id="colours-h">Colours</h2>
              <div className="swatches">
                {COLOURS.map((c) => (
                  <div className="swatch" key={c.hex}>
                    <div className="chip" style={{ background: c.hex }} />
                    <div className="nm">{c.name}</div>
                    <div className="hx">{c.hex}</div>
                  </div>
                ))}
              </div>
            </section>

            <section id="type" aria-labelledby="type-h">
              <h2 className="ext" id="type-h">Type</h2>
              <div className="types">
                <div className="typecard">
                  <div className="big ext">Unbounded</div>
                  <div className="use">Titles and numbers</div>
                </div>
                <div className="typecard">
                  <div className="big inter">Inter</div>
                  <div className="use">Everything else</div>
                </div>
              </div>
            </section>

            <div className="brandcta">
              <a href="/brand/earnkit-brand.zip" className="btn" download>
                <DownloadSimple size={17} weight="bold" />
                Download everything
              </a>
              <span className="fnt">SVG and PNG, ink and white, plus the badge.</span>
            </div>
          </article>
        </div>
      </main>
      <Footer />
    </div>
  );
}
