import { CALLS_DOCS, type Docs } from './docs-copy'
import { INTROS_DOCS } from './docs-intros'
import { introsOn } from './intros/base'

/** What the docs say today. */
export const docsNow = (): Docs => (introsOn() ? INTROS_DOCS : CALLS_DOCS)
