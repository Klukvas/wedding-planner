import { loadRootEnv, repoRoot } from '@wp/config/paths';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

loadRootEnv();

const root = repoRoot();

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: root,
  turbopack: { root },
  poweredByHeader: false,
  reactStrictMode: true,
  // Link tokens are part of these paths and must not reach the request log.
  logging: {
    incomingRequests: { ignore: [/^\/(i|t|find|unsubscribe|consent|verify|reset|join)\b/] },
  },
  experimental: {
    // Uploads go through the /api rewrite; the API enforces the real 10 MB limit.
    proxyClientMaxBodySize: '12mb',
  },
};

export default createNextIntlPlugin('./src/i18n/request.ts')(config);
