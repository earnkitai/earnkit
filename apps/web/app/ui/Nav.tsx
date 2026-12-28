import { connection } from 'next/server';
import { callsHomeOn } from '../../lib/front/people';
import { introsOn } from '../../lib/intros/base';
import { knownHere } from '../../lib/intros/who';
import { NavBar, type NavProps } from './NavBar';

/** The bar on every page. Its main link follows the home page: intros once they are on, else people or creators. */
export async function Nav(props: NavProps) {
  // Asked when the page is, never while building it.
  await connection();
  return introsOn() ? <NavBar {...props} intros known={await knownHere()} /> : <NavBar {...props} calls={await callsHomeOn()} />;
}
