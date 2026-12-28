import type { ComponentProps } from 'react';
import { connection } from 'next/server';
import { callsHomeOn } from '../../lib/front/people';
import { NavBar } from './NavBar';

/** The bar on every page. Its main link follows the home page: people once that is about calls, creators until then. */
export async function Nav(props: Omit<ComponentProps<typeof NavBar>, 'calls'>) {
  // Asked when the page is, never while building it.
  await connection();
  return <NavBar {...props} calls={await callsHomeOn()} />;
}
