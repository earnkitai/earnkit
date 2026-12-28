'use client';

import { useEffect } from 'react';

/** Takes the link out of the address and the history, once the page has it. */
export function CleanAddress() {
  useEffect(() => history.replaceState(null, '', location.pathname), []);
  return null;
}
