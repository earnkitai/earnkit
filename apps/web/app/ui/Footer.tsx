import { connection } from 'next/server';
import { callsHomeOn } from '../../lib/front/people';
import { introsOn } from '../../lib/intros/base';
import { FootBar } from './FootBar';

/** The footer on every page. */
export async function Footer({ front = false }: { front?: boolean }) {
  await connection();
  return introsOn() ? <FootBar intros front={front} /> : <FootBar calls={await callsHomeOn()} front={front} />;
}
