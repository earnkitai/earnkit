import { Wordmark } from '../ui/Logo';
import { Arrow, StepIcon } from './icons';
import {
  HOME_BACKED, HOME_CLOSE, HOME_COMPANY, HOME_DOCS, HOME_FOOT_LINKS, HOME_HERO, HOME_INVESTORS, HOME_START, HOME_STEPS,
  HOME_SUB, START_URL,
} from '../../../lib/v5/home-copy';

/** The hero painting's files (public/art) and the width each is asked at: the scene is at most 1328px wide. */
export const HERO_SRCSET = '/art/hero-eckersberg-800.jpg 800w, /art/hero-eckersberg-1600.jpg 1600w, /art/hero-eckersberg-3200.jpg 3200w';
/**
 * The width the hero painting is asked at. At 860px and under it asks for 533px, so a phone takes the 1600 file at
 * most: 533 x 3 = 1599 (3x) and 533 x 2 = 1066 (2x) both pick 1600w, 1x picks 800w. Wider, it asks for the full
 * screen width (v1.3: the hero opens edge to edge where the browser can tie it to scroll), so the 3200 file (1.6 MB)
 * goes to screens that need more than 1600 pixels across: a 1440 screen at 2x, or one wider than 1600 at 1x.
 */
export const HERO_SIZES = '(max-width: 860px) 533px, 100vw';
const HERO_SRC = '/art/hero-eckersberg-1600.jpg';

/** A footer link's shape (`HOME_FOOT_LINKS`). */
type FootLink = { label: string; href: string; external: boolean; phoneOnly: boolean };

/** The one-line footer: the company, then the links. The home page's, and the docs page's with its own links (site v1.4). */
export function HomeFoot({ links = HOME_FOOT_LINKS }: { links?: readonly FootLink[] }) {
  return (
    <footer className="fd-foot">
      <span>{HOME_COMPANY}</span>
      <nav aria-label="Footer">
        {links.map((l) => (
          <a key={l.href} href={l.href} {...(l.external ? { rel: 'noopener' } : {})} {...(l.phoneOnly ? { className: 'fd-phone-only' } : {})}>
            {l.label}
          </a>
        ))}
      </nav>
    </footer>
  );
}

/** The white pill, three times on the home page (the nav, the hero, the closing scene) and twice on /docs, all to `START_URL` (another site, so rel="noopener"). */
export function StartButton({ big = false }: { big?: boolean }) {
  return (
    <a href={START_URL} rel="noopener" className={big ? 'fd-btn fd-btn-big' : 'fd-btn'}>
      {HOME_START}
      <Arrow />
    </a>
  );
}

/** One copy of the investor line. The second copy only fills the loop, so it is hidden from readers. */
function Investors({ copy = false }: { copy?: boolean }) {
  return (
    <ul role="list" className="fd-logos" {...(copy ? { 'aria-hidden': true } : { 'aria-labelledby': 'fd-backed' })}>
      {HOME_INVESTORS.map((v) => (
        <li key={v.file}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a small SVG file, no image optimizer (plan cost rule) */}
          <img src={`/investors/${v.file}.svg`} alt={copy ? '' : v.name} width={v.width} height={v.height} loading="lazy" decoding="async" />
        </li>
      ))}
    </ul>
  );
}

/**
 * The home page (site v1, "Earn your first dollar"): the hero on Eckersberg's arches with its own floating nav, the
 * investor line, the three painted steps, the closing scene (a glow and a dot grid, no painting) and the one-line footer. A server
 * component with no client code: the hover effects and the moving line are CSS (app/home.css), and the page reads the
 * same with scripts off. It renders inside the layout's `main`, without the site header (app/@header/page.tsx) or the
 * site footer. Internal links are plain `<a>`: a client-side move from / would keep the empty header slot on the next
 * page, and a full load does not.
 */
export default function FirstDollar() {
  return (
    <div className="fd-site">
      <section className="fd-hero" aria-labelledby="fd-title">
        {/* High priority and not lazy, so React preloads it from the head, with the same srcset and sizes. */}
        {/* eslint-disable-next-line @next/next/no-img-element -- pre-sized variants, no image optimizer (plan cost rule) */}
        <img className="fd-art" src={HERO_SRC} srcSet={HERO_SRCSET} sizes={HERO_SIZES} alt="" fetchPriority="high" decoding="async" />
        <nav className="fd-nav" aria-label="Main">
          <Wordmark width={116} height={22} />
          <div className="fd-nav-right">
            <a className="fd-glass" href="/docs">
              {HOME_DOCS}
            </a>
            <StartButton />
          </div>
        </nav>
        <div className="fd-hero-in">
          <h1 id="fd-title">{HOME_HERO}</h1>
          <p>{HOME_SUB}</p>
          <StartButton big />
        </div>
      </section>

      <section className="fd-backed" aria-labelledby="fd-backed">
        <p id="fd-backed" className="fd-label">
          {HOME_BACKED}
        </p>
        <div className="fd-marquee">
          <div className="fd-track">
            <Investors />
            <Investors copy />
          </div>
        </div>
      </section>

      <ol role="list" className="fd-steps">
        {HOME_STEPS.map((s) => (
          <li key={s.key} className={`fd-step fd-step-${s.key}`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- one pre-sized file, no image optimizer (plan cost rule) */}
            <img className="fd-art" src={`/art/step-${s.key}-1200.jpg`} alt="" loading="lazy" decoding="async" />
            <span className="fd-chip">
              <StepIcon step={s.key} />
            </span>
            <h2>{s.name}</h2>
            <p>{s.line}</p>
          </li>
        ))}
      </ol>

      {/* No painting here: the glow and the dot grid are CSS (home.css). */}
      <section className="fd-close" aria-labelledby="fd-close-title">
        <h2 id="fd-close-title">{HOME_CLOSE}</h2>
        <StartButton big />
      </section>

      <HomeFoot />
    </div>
  );
}
