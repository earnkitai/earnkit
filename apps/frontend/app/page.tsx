import FirstDollar from './components/home/FirstDollar';
import { HOME_METADATA, ldText, WEBSITE_LD } from './lib/meta';

export const metadata = HOME_METADATA;

/**
 * The home page (site v1): "Earn your first dollar". It reads nothing, so it is static. The grants landing that was
 * here is at /grants. The WebSite block sits beside the layout's Organization block.
 */
export default function Home() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldText(WEBSITE_LD) }} />
      <FirstDollar />
    </>
  );
}
