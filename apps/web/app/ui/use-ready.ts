'use client';

import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

/** True once the page is interactive. A form's button waits for it, so an early tap can't reload the page and lose the text. */
export function useReady(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready;
}

/**
 * On a slow phone people type before the page is interactive. Hands `take` what the box already says, once, when that is
 * not what the page put there.
 */
export function useEarlyText(box: RefObject<HTMLInputElement | HTMLTextAreaElement | null>, shown: string, take: (typed: string) => void) {
  useLayoutEffect(() => {
    const typed = box.current?.value;
    if (typed !== undefined && typed !== shown) take(typed);
    // Once, when the page becomes interactive.
  }, []);
}

/** For the button of a form: off until the page is interactive, without looking off (calls.css). */
export const wait = (ready: boolean) => ({ disabled: !ready, 'data-wait': ready ? undefined : '' });
