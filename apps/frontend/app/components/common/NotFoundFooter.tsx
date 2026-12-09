'use client';

import Footer from './Footer';

/**
 * The site footer of the 404 page, as a client component (brain v1, second review pass). Next sends the root
 * not-found page along in every page's data, so a footer rendered on the server put its install button's words in
 * the data of a seller's terms page (/t/<slug>). Rendered from here, only a reference travels; the 404 page's own
 * HTML is the same footer as before.
 */
export default function NotFoundFooter() {
  return <Footer />;
}
