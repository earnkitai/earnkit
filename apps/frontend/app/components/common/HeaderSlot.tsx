'use client';

import { usePathname } from 'next/navigation';
import { isSellerPage } from '../../../lib/brain/seller-page';

/**
 * Where the layout puts the site header (brain v1 Phase C fix round). On a project's terms page (/t/<slug>) it
 * renders nothing: that page is a seller's, on EarnKit's domain, and must not carry EarnKit's navigation or its
 * install button. Every other path gets the header as before.
 */
export default function HeaderSlot({ children }: { children: React.ReactNode }) {
  return isSellerPage(usePathname()) ? null : <>{children}</>;
}
