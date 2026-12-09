/**
 * The footer's words (v6.1.17 final round): a module with no imports, so the footer renders in a client file (the guide's
 * error panel) without pulling site-copy's server reads. site-copy re-exports each; every other importer keeps it.
 */
export const CTA_INSTALL = 'Add EarnKit to your agent';
export const NAV_RECORD = 'Your record';
/** The header's install pill (brain v1, second review pass: here so the header too renders in a client file). The pill says the CTA's words; `Add` under 360px. */
export const NAV_INSTALL = CTA_INSTALL;
export const NAV_INSTALL_SHORT = 'Add';
export const FOOT_CTA = 'Ask your agent: What can I earn?';
export const ART_CREDIT = 'Art: C.W. Eckersberg, 1815 · G.P. Panini, c. 1734';
