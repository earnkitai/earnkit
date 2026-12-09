import Link from 'next/link';
import Footer from '../../components/common/Footer';
import { pageMeta } from '../../lib/meta';
import { CARD_PANEL, H1_SITE, PAGE_COL } from '../../components/site/ui';
import { START_DOC, START_URL } from '../../../lib/v5/home-copy';

export const metadata = pageMeta({ path: '/docs/start', title: `${START_DOC.title} · EarnKit`, description: START_DOC.description });

/**
 * The Start page (site v1): the three setup steps, in the terms page's shape (one column of panels, the site header
 * and footer). It reads nothing, so it is static. Its words are START_DOC (lib/v5/home-copy.ts).
 */
export default function StartPage() {
  return (
    <>
      <div className={`${PAGE_COL} flex flex-col gap-4 pt-8 md:pt-12`}>
        <h1 className={H1_SITE}>{START_DOC.title}</h1>
        <p className="text-[16px] leading-normal text-s-muted">{START_DOC.intro}</p>
        {/* The team tools are not self-serve yet: the way in is Jenil, through the home page's Start earning link. */}
        <a href={START_URL} rel="noopener" className="inline-flex min-h-11 items-center self-start text-[15px] text-s-text underline underline-offset-4">
          {START_DOC.start}
        </a>
        <ol role="list" className="flex flex-col gap-4">
          {START_DOC.steps.map((s, i) => (
            <li key={s.title} className={`${CARD_PANEL} flex flex-col gap-3 p-6 md:p-8`}>
              <h2 className="ek-serif text-[28px] leading-none md:text-[32px]">
                {i + 1}. {s.title}
              </h2>
              <p className="text-[16px] leading-normal text-s-muted">{s.text}</p>
              {'link' in s ? (
                <Link href={s.link.href} className="inline-flex min-h-11 items-center self-start text-[15px] text-s-text underline underline-offset-4">
                  {s.link.label}
                </Link>
              ) : null}
            </li>
          ))}
        </ol>
      </div>
      <Footer />
    </>
  );
}
