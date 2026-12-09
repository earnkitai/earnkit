/**
 * Brain v1 Phase C fix round: which paths are a seller's page, not EarnKit's. The layout leaves the site header off
 * them (components/common/HeaderSlot.tsx). Pure, and imports nothing, so a client component can use it.
 */
const SELLER_PAGE = /^\/t\/[^/]+\/?$/;

/** Whether a path is a project's terms page (/t/<slug>). Pure. */
export const isSellerPage = (pathname: string | null | undefined): boolean => typeof pathname === 'string' && SELLER_PAGE.test(pathname);
