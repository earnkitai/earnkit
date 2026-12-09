import Header from '../../../components/common/Header';
import { loadTerms } from '../../../t/[slug]/load';

/** Per request, like the page it stands above. */
export const dynamic = 'force-dynamic';

/**
 * The layout's `header` slot at /t/<slug> (brain v1, second review pass). When the project's terms page renders,
 * the slot is empty: that page is a seller's, on EarnKit's domain, so EarnKit's navigation and install button are
 * not on it, in the HTML or in the page's data. When there is no such page (a 404) or the read failed (the
 * unavailable panel), the page shown is EarnKit's own and keeps the site header. One read, shared with the page.
 */
export default async function TermsHeader({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await loadTerms(slug);
  return page === null || page === 'error' ? <Header /> : null;
}
