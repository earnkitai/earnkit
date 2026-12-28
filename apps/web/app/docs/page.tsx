import { Nav } from '../ui/Nav';
import { Footer } from '../ui/Footer';
import { JsonLd } from '../ui/JsonLd';
import { Para } from '../ui/Prose';
import { getSignedInNav } from '../../lib/auth/session';
import { DOCS_SECTIONS, FAQ, faqJsonLd } from '../../lib/docs-copy';
import { pageMeta } from '../../lib/meta';

export const dynamic = 'force-dynamic';
export const metadata = pageMeta('Docs', 'How calls on EarnKit work: what they cost, picking a time, calling off, refunds and when you are paid. Paid posts on X too.');

export default async function DocsPage() {
  const signedIn = await getSignedInNav();
  return (
    <div className="sky page">
      <Nav active="docs" signedIn={signedIn} />
      <main className="cpage">
        <div className="cwrap">
          <nav className="ctoc" aria-label="On this page">
            {DOCS_SECTIONS.map((s) => (
              <a key={s.id} href={`#${s.id}`}>{s.title}</a>
            ))}
            <a href="#faq">FAQ</a>
          </nav>
          <article className="prose">
            <h1 className="ext">Docs</h1>
            <p className="lede">Everything you may want to check before you book or get booked.</p>
            {DOCS_SECTIONS.map((s) => (
              <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`}>
                <h2 className="ext" id={`${s.id}-h`}>{s.title}</h2>
                {s.blocks.map((b, i) => (
                  <div key={i}>
                    {b.h ? <h3>{b.h}</h3> : null}
                    {b.p.map((p, j) => (
                      <Para key={j} text={p} />
                    ))}
                  </div>
                ))}
              </section>
            ))}
            <section id="faq" className="faq" aria-labelledby="faq-h">
              <h2 className="ext" id="faq-h">FAQ</h2>
              {FAQ.map((f) => (
                <div key={f.q}>
                  <h3>{f.q}</h3>
                  <Para text={f.a} />
                </div>
              ))}
            </section>
          </article>
        </div>
      </main>
      <Footer />
      <JsonLd data={faqJsonLd()} />
    </div>
  );
}
