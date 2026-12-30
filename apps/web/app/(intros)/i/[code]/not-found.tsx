'use client';

import { usePathname } from 'next/navigation';
import { ContinueWithX, Screen, Title } from '../../parts';

/** The same for a stranger, an unknown code, and someone whose link has run out. */
export default function NotFound() {
  const path = usePathname();
  return (
    <Screen id="none">
      <Title hint="Open it from our newest email, or continue with X if that’s how you joined.">We can’t open this here.</Title>
      <ContinueWithX next={path} />
    </Screen>
  );
}
