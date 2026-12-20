import type { Metadata } from 'next';
import { Inter, Unbounded } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-inter', display: 'swap' });
const unbounded = Unbounded({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-unbounded', display: 'swap' });

export const metadata: Metadata = {
  title: 'EarnKit',
  description: 'See what a post from you is worth, then get booked for it.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${unbounded.variable}`}>
      <body>{children}</body>
    </html>
  );
}
