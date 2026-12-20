import type { Metadata } from 'next';

/**
 * Page title and description. Open Graph and Twitter come from the root layout and
 * app/opengraph-image; setting openGraph here would drop the inherited site card.
 */
export function pageMeta(title: string, description: string): Metadata {
  return { title, description };
}
