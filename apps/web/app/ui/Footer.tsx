import { connection } from 'next/server';
import { callsHomeOn } from '../../lib/front/people';
import { FootBar } from './FootBar';

/** The footer on every page. */
export async function Footer() {
  await connection();
  return <FootBar calls={await callsHomeOn()} />;
}
