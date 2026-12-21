import type { NextConfig } from 'next';
import { legacyRewrites } from './lib/legacy';

const nextConfig: NextConfig = {
  devIndicators: false,
  experimental: {
    // Pass-through calls to the old app (/mcp, /oauth, /api/cron) can run long; Next's default cuts them at 30s.
    proxyTimeout: 120_000,
  },
  // With KIT_LEGACY_ORIGIN set, paths apps/web does not own pass through to the old service.
  async rewrites() {
    return legacyRewrites(process.env);
  },
};

export default nextConfig;
