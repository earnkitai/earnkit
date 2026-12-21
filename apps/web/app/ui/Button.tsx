import Link from 'next/link';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Props = {
  variant?: 'ink' | 'ghost';
  size?: 'md' | 'sm' | 'nav';
  href?: string;
  children: ReactNode;
  className?: string;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'>;

export function Button({ variant = 'ink', size = 'md', href, children, className = '', ...rest }: Props) {
  const cls = ['btn', variant === 'ghost' ? 'ghost' : '', size === 'sm' ? 'sm' : '', size === 'nav' ? 'navbtn' : '', className]
    .filter(Boolean)
    .join(' ');
  if (href) {
    return (
      <Link href={href} className={cls}>
        {children}
      </Link>
    );
  }
  return (
    <button type="button" className={cls} {...rest}>
      {children}
    </button>
  );
}
