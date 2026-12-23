'use client';

import { createPortal } from 'react-dom';
import { PayoutSheet } from '../PayoutSheet';

/**
 * "Where should we send your money?" for a creator with no wallet saved, opened by Accept or Counter. It sits
 * above the answer sheet (portalled to the body, like Sheet) and runs `onConfirm` with what was picked; the
 * answer is sent from there, so the wallet and the yes are one step.
 */
export function WalletStep({
  onClose,
  onConfirm,
  label,
}: {
  onClose: () => void;
  onConfirm: (input: string, via: 'base' | 'wallet') => Promise<string | undefined>;
  label: string;
}) {
  return createPortal(
    <div style={{ position: 'relative', zIndex: 40 }}>
      <PayoutSheet open onClose={onClose} onConfirm={onConfirm} confirmLabel={label} note="USDC on Base. You are paid 24 hours after it's live." />
    </div>,
    document.body,
  );
}
