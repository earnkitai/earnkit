import { permanentRedirect } from 'next/navigation';

/** Where the v8.0 home page waited. */
export default function WelcomePage() {
  permanentRedirect('/');
}
