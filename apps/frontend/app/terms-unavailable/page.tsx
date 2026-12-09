import { Unavailable } from '../components/site/Unavailable';
import { TERMS_UNAVAILABLE } from '../../lib/brain/terms';

/**
 * Where proxy.ts sends a project's terms path (/t/<slug>) when the project could not be read (brain v1 C2): rendered
 * per request, so the failure is never cached and the next request reads again. Never a 404. Not in the sitemap.
 */
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Terms', robots: { index: false, follow: false } };

export default function TermsUnavailablePage() {
  return <Unavailable text={TERMS_UNAVAILABLE} />;
}
