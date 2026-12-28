import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { introsOn } from '../../lib/intros/base';

/** First in every page as well as the layout: Next runs both at once, so the layout's 404 would not stop the page from reading. Asked at request time, never while building. */
export async function onlyWhenOn(): Promise<void> {
  await connection();
  if (!introsOn()) notFound();
}
