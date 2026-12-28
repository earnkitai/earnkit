import { Nav } from './Nav';
import { Footer } from './Footer';
import { Para } from './Prose';
import { getSignedInNav } from '../../lib/auth/session';

export type LegalSection = { title: string; p: string[] };

export const LAST_UPDATED = 'Last updated 28 December 2026';

/** Terms and Privacy: one short column, plain words. */
export async function LegalPage({ title, lede, updated = LAST_UPDATED, sections }: { title: string; lede: string; updated?: string; sections: LegalSection[] }) {
  const signedIn = await getSignedInNav();
  return (
    <div className="sky page">
      <Nav signedIn={signedIn} />
      <main className="cpage">
        <div className="cwrap one">
          <article className="prose">
            <h1 className="ext">{title}</h1>
            <p className="lede">{lede}</p>
            <p className="upd">{updated}</p>
            {sections.map((s) => (
              <section key={s.title} style={{ marginTop: 44 }}>
                <h2 className="ext" style={{ fontSize: 22 }}>{s.title}</h2>
                <div>
                  {s.p.map((p, i) => (
                    <Para key={i} text={p} />
                  ))}
                </div>
              </section>
            ))}
          </article>
        </div>
      </main>
      <Footer />
    </div>
  );
}
