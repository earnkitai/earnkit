import Header from '../components/common/Header';

/**
 * The layout's `header` slot on every path but a project's terms page (brain v1, second review pass): the site
 * header, as the layout itself rendered it before. The site's 404 and the unavailable pages get it too.
 */
export default function HeaderDefault() {
  return <Header />;
}
