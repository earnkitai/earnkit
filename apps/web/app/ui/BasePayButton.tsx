import type { ComponentPropsWithRef } from 'react';

/** Black pill with Base's white square mark. The Base blue never appears outside Base's own window. */
export function BasePayButton({ label = 'Pay on Base', ...rest }: { label?: string } & ComponentPropsWithRef<'button'>) {
  return (
    <button type="button" className="paybtn" {...rest}>
      <span className="bw" aria-hidden="true" />
      {label}
    </button>
  );
}
