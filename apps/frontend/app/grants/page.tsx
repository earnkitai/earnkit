import HomeView from '../HomeView';
import { getLanding } from '../lib/landing-cache';
import { GRANTS_TITLE, pageMeta } from '../lib/meta';
import { ONE_LINE } from '../../lib/v5/site-copy';

export const metadata = pageMeta({ path: '/grants', title: GRANTS_TITLE, description: ONE_LINE });

/** The landing data is read server-side and revalidated every 10 minutes. */
export const revalidate = 600;

/**
 * The grants landing (site v1): the page that was the home page until the home page became "Earn your first dollar".
 * The same view, the same site header (the layout's header slot) and footer.
 */
export default async function Grants() {
  return <HomeView landing={await getLanding()} />;
}
