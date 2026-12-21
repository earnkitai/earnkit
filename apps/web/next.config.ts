import type { NextConfig } from 'next';
import { legacyRewrites } from './lib/legacy';

const nextConfig: NextConfig = {
  devIndicators: false,
  // With KIT_LEGACY_ORIGIN set, paths apps/web does not own pass through to the old service.
  async rewrites() {
    return legacyRewrites(process.env);
  },
};

export default nextConfig;
