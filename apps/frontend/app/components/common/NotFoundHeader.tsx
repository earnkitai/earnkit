'use client';

import Header from './Header';

/**
 * The site header where the layout has no `header` slot: the 404 for a path no route serves (brain v1, second
 * review pass). A client component for the same reason as NotFoundFooter: Next sends that 404's layout along in
 * every page's data, and a header rendered on the server would put its words in the data of a seller's terms page.
 */
export default function NotFoundHeader() {
  return <Header />;
}
