import { permanentRedirect } from 'next/navigation';

/** Old links point here; the install steps live on /grants/docs. */
export default function Install() {
  permanentRedirect('/grants/docs#install');
}
