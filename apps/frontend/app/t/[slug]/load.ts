import { cache } from 'react';
import { termsPageBySlug, type TermsPage } from '../../../lib/brain/terms';

/**
 * The terms page at a slug, null for a 404, or 'error' when the read failed. Wrapped in React's `cache`, so the
 * metadata, the page and the layout's header slot (app/@header/t/[slug]/page.tsx) of one request share one read;
 * nothing is kept between requests.
 */
export const loadTerms = cache(async (slug: string): Promise<TermsPage | null | 'error'> => {
  try {
    return await termsPageBySlug(slug);
  } catch {
    return 'error';
  }
});
