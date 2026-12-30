'use client';

import type { ComponentProps } from 'react';
import { writeDraft } from '../(intros)/intro/draft';

/** A form after which this browser may be somebody else's: what was typed for an intro and not sent goes with it. */
export const Forgets = (props: ComponentProps<'form'>) => <form {...props} onSubmit={() => writeDraft(null)} />;
