import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  serverExternalPackages: ['@surf-ai/sdk'],
  images: {
    unoptimized: true,
  },
  // `next dev` otherwise appends Next.js agent and upgrade blocks to AGENTS.md
  // on first start, leaving an uncommitted change in a freshly created app.
  // AGENTS.md already describes this app; the Next.js guides stay readable in
  // node_modules/next/dist/docs/.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
