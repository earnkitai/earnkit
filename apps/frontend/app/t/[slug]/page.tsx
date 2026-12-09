import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Unavailable } from '../../components/site/Unavailable';
import { CARD_PANEL, H1_SITE, PAGE_COL } from '../../components/site/ui';
import { NOT_FOUND_METADATA } from '../../../lib/v5/site-copy';
import { HOSTED_LINE, TERMS_UNAVAILABLE, termsPageBySlug, type TermsPage } from '../../../lib/brain/terms';

/**
 * Brain v1 C2: rendered per request, never built ahead and never cached, so a project that was killed or changed
 * shows at once and a 404 is never kept.
 */
export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };
const NO_INDEX = { index: false, follow: false } as const;

/**
 * The page at a slug, null for a 404, or 'error' when the read failed. Wrapped in React's `cache`, so the metadata
 * and the page of one request share one read; nothing is kept between requests.
 */
const load = cache(async (slug: string): Promise<TermsPage | null | 'error'> => {
  try {
    return await termsPageBySlug(slug);
  } catch {
    return 'error';
  }
});

/** The site's own author and keywords (the layout's) are taken off: the page is the seller's, not EarnKit's. */
const NOT_EARNKIT = { authors: null, keywords: null } as const;

/**
 * Never indexed: the page is for a buyer who was sent its address. The card is the seller's, not EarnKit's: its own
 * title and description, no image, and none of the site's marketing (author, keywords).
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const page = await load(slug);
  if (page === null) return NOT_FOUND_METADATA;
  if (page === 'error') return { title: 'Terms', robots: NO_INDEX, ...NOT_EARNKIT };
  const title = `${page.product_name}: terms`;
  return {
    title,
    description: page.sold_by,
    robots: NO_INDEX,
    ...NOT_EARNKIT,
    openGraph: { type: 'website', title, description: page.sold_by },
    twitter: { card: 'summary', title, description: page.sold_by },
  };
}

/**
 * A project's terms page: the seven legal items and nothing else. No pay button, no sales copy, and none of the
 * site's own chrome: no install button and no site footer, only one plain line that says who hosts the page (the
 * layout's HeaderSlot leaves the site header off this path). Every word a founder supplied is
 * rendered as text; the one link is the seller's contact, an email address, as a mailto link (offer.ts).
 * A slug with no page never reaches here: proxy.ts rewrites it to a path no route serves, so the site's 404 page is
 * in the server HTML with status 404. notFound() stays as the fallback (a project killed between the two reads). A
 * failed read shows the unavailable panel, never a 404.
 */
export default async function ProjectTermsPage({ params }: Props) {
  const { slug } = await params;
  const page = await load(slug);
  if (page === null) notFound();
  if (page === 'error') return <Unavailable text={TERMS_UNAVAILABLE} />;
  return (
    <>
      <div className={`${PAGE_COL} flex flex-col gap-4 pt-8 md:pt-12`}>
        <h1 className={H1_SITE}>{page.product_name}</h1>
        <section aria-label="About this page" className={`${CARD_PANEL} flex flex-col gap-3 p-6 md:p-8`}>
          <p className="text-[18px] leading-normal text-s-text">{page.label}</p>
          <p className="text-[16px] leading-normal text-s-muted">{page.sold_by}</p>
          <p className="text-[16px] leading-normal text-s-muted">{page.dated}</p>
        </section>
        {page.items.map((item, i) => (
          <section key={item.title} aria-label={item.title} className={`${CARD_PANEL} flex flex-col gap-3 p-6 md:p-8`}>
            <h2 className="ek-serif text-[28px] leading-none md:text-[32px]">
              {i + 1}. {item.title}
            </h2>
            {item.lines.map((line, j) => (
              <p key={j} className="break-words text-[16px] leading-normal text-s-muted">
                {line}
              </p>
            ))}
            {item.contact ? (
              <p className="break-words text-[16px] leading-normal text-s-muted">
                Contact:{' '}
                <a href={page.contact.href} rel="nofollow noopener" className="underline underline-offset-4 hover:text-s-text">
                  {page.contact.text}
                </a>
              </p>
            ) : null}
          </section>
        ))}
      </div>
      <footer className={`${PAGE_COL} py-8`}>
        <p className="text-[14px] leading-normal text-s-dim">{HOSTED_LINE}</p>
      </footer>
    </>
  );
}
