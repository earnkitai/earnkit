import { ldText, ORGANIZATION_LD } from '../../lib/meta';

/** The site's one Organization block (app/lib/meta.ts), in the layout's head on every page. */
export default function SchemaOrg() {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldText(ORGANIZATION_LD) }} />;
}
