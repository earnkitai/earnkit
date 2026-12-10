import Footer from '../../components/common/Footer';
import DocsView from './DocsView';
import { DOCS_INSTALL_TITLE } from '../../../lib/v5/site-copy';
import { docsDescription } from '../../../lib/v5/proof-copy';
import { pageMeta } from '../../lib/meta';

export function generateMetadata() {
  return pageMeta({ path: '/grants/docs', title: `${DOCS_INSTALL_TITLE} · EarnKit`, description: docsDescription() });
}

/**
 * The grant tool's docs, at /grants/docs (site v1.4; they were /docs): the install steps and the six cards, with the
 * site header and the full footer, unchanged. It reads nothing, so it is static. /docs is now the guide to the product
 * (app/docs/page.tsx), which keeps the old anchors and links here.
 */
export default function DocsPage() {
  return (
    <>
      <DocsView />
      <Footer />
    </>
  );
}
