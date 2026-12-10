import { permanentRedirect } from 'next/navigation';

/** Site v1.4: the Start page is the docs page's "How to start" section, so old links land there. */
export default function StartPage() {
  permanentRedirect('/docs#start');
}
