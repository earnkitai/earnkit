import { Wordmark } from '../components/ui/Logo';
import { HomeFoot, StartButton } from '../components/home/FirstDollar';
import { HOME_IMAGE, pageMeta } from '../lib/meta';
import {
  DOCS_BEGIN, DOCS_DAY, DOCS_DESCRIPTION, DOCS_FOOT_LINKS, DOCS_GRANT_TOOL, DOCS_HOME_LABEL, DOCS_META_TITLE, DOCS_NEED, DOCS_NOT,
  DOCS_QUESTIONS, DOCS_STANDS, DOCS_SUB, DOCS_TITLE, DOCS_TRACKS, DOCS_WHAT,
} from '../../lib/v5/docs-copy';

/** The home page's card, with this page's own title, description and address. */
export const metadata = pageMeta({ path: '/docs', title: DOCS_META_TITLE, description: DOCS_DESCRIPTION, image: HOME_IMAGE });

/** One section of the guide: a Kaftan title on the left (above, on a phone), its words on the right. */
function Part({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="fd-doc-part">
      <h2 id={`${id}-title`}>{title}</h2>
      <div className="fd-doc-body">{children}</div>
    </section>
  );
}

const lines = (text: readonly string[]) => text.map((t) => <p key={t}>{t}</p>);

/**
 * /docs (site v1.4): the guide to the product, in the home page's look (home.css: the `fd-` classes, with `fd-doc-`
 * for this page). A server component with no client code; it reads nothing, so it is static. No site header (the
 * slot at app/@header/docs is empty) and the home page's one-line footer. Its words are lib/v5/docs-copy.ts. The grant
 * tool's install docs that stood here are at /grants/docs; the last section keeps the old anchors and links there.
 * Links are plain `<a>`, as on the home page: a full load brings the next page's own header.
 */
export default function DocsPage() {
  return (
    <div className="fd-site fd-docs">
      <header className="fd-doc-head">
        {/* eslint-disable-next-line @next/next/no-img-element -- one pre-sized file, no image optimizer (plan cost rule) */}
        <img className="fd-art" src="/art/hero-eckersberg-1600.jpg" alt="" decoding="async" />
        <nav className="fd-nav" aria-label="Main">
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full load, so the home page's empty header slot is its own */}
          <a href="/" aria-label={DOCS_HOME_LABEL} className="fd-doc-home">
            <Wordmark width={116} height={22} decorative />
          </a>
          <StartButton />
        </nav>
        <div className="fd-doc-head-in">
          <h1>{DOCS_TITLE}</h1>
          <p>{DOCS_SUB}</p>
        </div>
      </header>

      <article className="fd-doc">
        <Part id={DOCS_WHAT.id} title={DOCS_WHAT.title}>
          {lines(DOCS_WHAT.text)}
        </Part>

        <Part id={DOCS_DAY.id} title={DOCS_DAY.title}>
          <ol role="list" className="fd-doc-steps">
            {DOCS_DAY.steps.map((s, i) => (
              <li key={s.name}>
                <span className="fd-doc-num" aria-hidden="true">
                  {i + 1}
                </span>
                <h3>{s.name}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ol>
        </Part>

        <Part id={DOCS_NEED.id} title={DOCS_NEED.title}>
          <ul role="list" className="fd-doc-list">
            {DOCS_NEED.items.map((n) => (
              <li key={n.name}>
                <h3>{n.name}</h3>
                <p>{n.text}</p>
              </li>
            ))}
          </ul>
        </Part>

        <Part id={DOCS_BEGIN.id} title={DOCS_BEGIN.title}>
          {lines(DOCS_BEGIN.text)}
          <p className="fd-doc-action">
            <StartButton big />
          </p>
        </Part>

        <Part id={DOCS_TRACKS.id} title={DOCS_TRACKS.title}>
          <ul role="list" className="fd-doc-list">
            {DOCS_TRACKS.items.map((t) => (
              <li key={t}>
                <p>{t}</p>
              </li>
            ))}
          </ul>
        </Part>

        <Part id={DOCS_NOT.id} title={DOCS_NOT.title}>
          {lines(DOCS_NOT.text)}
        </Part>

        <Part id={DOCS_STANDS.id} title={DOCS_STANDS.title}>
          {lines(DOCS_STANDS.text)}
        </Part>

        <Part id={DOCS_QUESTIONS.id} title={DOCS_QUESTIONS.title}>
          <dl className="fd-doc-list">
            {DOCS_QUESTIONS.items.map((x) => (
              <div key={x.q}>
                <dt>{x.q}</dt>
                <dd>{x.a}</dd>
              </div>
            ))}
          </dl>
        </Part>

        <Part id={DOCS_GRANT_TOOL.id} title={DOCS_GRANT_TOOL.title}>
          <ul role="list" className="fd-doc-list">
            {DOCS_GRANT_TOOL.rows.map((r) => (
              <li key={r.id} id={r.id}>
                <p>{r.text}</p>
                <a className="fd-doc-link" href={r.href}>
                  {r.link}
                </a>
              </li>
            ))}
          </ul>
        </Part>
      </article>

      <HomeFoot links={DOCS_FOOT_LINKS} />
    </div>
  );
}
