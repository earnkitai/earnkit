import type { NextConfig } from 'next';
import { legacyRewrites } from './lib/legacy';

const nextConfig: NextConfig = {
  devIndicators: false,
  experimental: {
    // Pass-through calls to the old app (/mcp, /oauth, /api/cron) can run long; Next's default cuts them at 30s.
    proxyTimeout: 120_000,
  },
  // The home page's video and stills carry a content hash in their names, so a browser may keep them for good.
  async headers() {
    return [{ source: '/hero/:file(.+\\.[0-9a-f]{8}\\.\\w+)', headers: [{ key: 'cache-control', value: 'public, max-age=31536000, immutable' }] }];
  },
  // With KIT_LEGACY_ORIGIN set, paths apps/web does not own pass through to the old service.
  async rewrites() {
    return legacyRewrites(process.env);
  },
};

export default nextConfig;
