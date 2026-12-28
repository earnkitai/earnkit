import { connection } from 'next/server';
import { Nav } from '../ui/Nav';
import { Footer } from '../ui/Footer';
import { JsonLd } from '../ui/JsonLd';
import { Para } from '../ui/Prose';
import { getSignedInNav } from '../../lib/auth/session';
import { faqJsonLd } from '../../lib/docs-copy';
import { docsNow } from '../../lib/docs-now';
import { pageMeta } from '../../lib/meta';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  await connection();
  return pageMeta(docsNow().title, docsNow().description);
}

export default async function DocsPage() {
  const signedIn = await getSignedInNav();
  const { lede, sections, faq } = docsNow();
  return (
    <div className="sky page">
      <Nav active="docs" signedIn={signedIn} />
      <main className="cpage">
        <div className="cwrap">
          <nav className="ctoc" aria-label="On this page">
            {sections.map((s) => (
              <a key={s.id} href={`#${s.id}`}>{s.title}</a>
            ))}
            <a href="#faq">FAQ</a>
          </nav>
          <article className="prose">
            <h1 className="ext">Docs</h1>
            <p className="lede">{lede}</p>
            {sections.map((s) => (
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
              {faq.map((f) => (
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
      <JsonLd data={faqJsonLd(faq)} />
    </div>
  );
}
