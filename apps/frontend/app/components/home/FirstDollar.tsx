import { Wordmark } from '../ui/Logo';
import { Arrow, StepIcon } from './icons';
import {
  HOME_BACKED, HOME_CLOSE, HOME_COMPANY, HOME_DOCS, HOME_FOOT_LINKS, HOME_HERO, HOME_INVESTORS, HOME_START, HOME_STEPS,
  HOME_SUB, START_URL,
} from '../../../lib/v5/home-copy';

/** The hero painting's files (public/art) and the width each is asked at: the scene is at most 1328px wide. */
export const HERO_SRCSET = '/art/hero-eckersberg-800.jpg 800w, /art/hero-eckersberg-1600.jpg 1600w, /art/hero-eckersberg-3200.jpg 3200w';
/**
 * At 860px and under the hero asks for 533px, so a phone takes the 1600 file at most: 533 x 3 = 1599 (3x) and
 * 533 x 2 = 1066 (2x) both pick 1600w, 1x picks 800w. The 3200 file (1.6 MB) is for wide 2x screens only
 * (1328 x 2 = 2656). The painting is drawn about 930px wide on a phone, so 1600 is still 1.7 pixels per point.
 */
export const HERO_SIZES = '(max-width: 860px) 533px, (max-width: 1360px) calc(100vw - 32px), 1328px';
/**
 * The closing painting fills its block's width: a 390px phone asks for 358px, so 2x (716) and 3x (1074) both take
 * the 1400 file; only a 2x screen wider than about 730px takes 2800.
 */
export const CLOSE_SRCSET = '/art/foot-panini-700.jpg 700w, /art/foot-panini-1400.jpg 1400w, /art/foot-panini-2800.jpg 2800w';
export const CLOSE_SIZES = '(max-width: 1360px) calc(100vw - 32px), 1328px';
const HERO_SRC = '/art/hero-eckersberg-1600.jpg';

/**
 * The white pill, all to `START_URL` (another site, so rel="noopener"): the nav, the hero and the closing scene on a
 * wide screen; on a phone the closing scene's gives way to one pinned to the bottom of the screen.
 */
function StartButton({ big = false, extra = '' }: { big?: boolean; extra?: string }) {
  return (
    <a href={START_URL} rel="noopener" className={`${big ? 'fd-btn fd-btn-big' : 'fd-btn'}${extra ? ` ${extra}` : ''}`}>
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
 * investor line, the three painted steps, the closing scene on Panini's Pantheon and the one-line footer. A server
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

      <section className="fd-close" aria-labelledby="fd-close-title">
        {/* eslint-disable-next-line @next/next/no-img-element -- pre-sized variants, no image optimizer (plan cost rule) */}
        <img
          className="fd-art"
          src="/art/foot-panini-1400.jpg"
          srcSet={CLOSE_SRCSET}
          sizes={CLOSE_SIZES}
          alt=""
          loading="lazy"
          decoding="async"
        />
        <h2 id="fd-close-title">{HOME_CLOSE}</h2>
        {/* On a phone this one is hidden: the pinned button below sits right over the scene. */}
        <StartButton big extra="fd-close-btn" />
      </section>

      <footer className="fd-foot">
        <span>{HOME_COMPANY}</span>
        <nav aria-label="Footer">
          {HOME_FOOT_LINKS.map((l) => (
            <a key={l.href} href={l.href} {...(l.external ? { rel: 'noopener' } : {})} {...(l.phoneOnly ? { className: 'fd-phone-only' } : {})}>
              {l.label}
            </a>
          ))}
        </nav>
      </footer>

      {/* Phone only (home.css): the button pinned to the bottom of the screen. Not rendered on a wider screen. */}
      <StartButton big extra="fd-pin" />
    </div>
  );
}
