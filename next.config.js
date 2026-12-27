/** @type {import('next').NextConfig} */
let supabaseHostname;
try {
  if (process.env.NEXT_PUBLIC_SUPABASE_URL) {
    supabaseHostname = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).hostname;
  }
} catch {
  supabaseHostname = undefined;
}

const nextConfig = {
  serverExternalPackages: ["mediabunny"],
  outputFileTracingIncludes: {
    "/api/posts/draft": ["./node_modules/mediabunny/package.json", "./node_modules/mediabunny/dist/bundles/mediabunny.node.cjs"],
    "/api/tiktok/post": ["./node_modules/mediabunny/package.json", "./node_modules/mediabunny/dist/bundles/mediabunny.node.cjs"],
    "/api/cron/publish-scheduled": ["./node_modules/mediabunny/package.json", "./node_modules/mediabunny/dist/bundles/mediabunny.node.cjs"],
  },
  reactStrictMode: true,
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'i.pravatar.cc',
        pathname: '/**',
      },
      ...(supabaseHostname
        ? [
            {
              protocol: 'https',
              hostname: supabaseHostname,
              pathname: '/**',
            },
          ]
        : []),
    ],
  },
  // Ensure proper routing
  trailingSlash: false,
  // Increase body size limit for file uploads (10GB for large videos)
  experimental: {
    serverActions: {
      bodySizeLimit: '10gb',
    },
  },
  // Suppress dynamic API sync access warnings in dev mode (Next.js 16 specific)
  // These warnings occur when browser devtools inspect params/searchParams
  logging: {
    incomingRequests: { ignore: [/^\/auth\/(?:reset-password|callback)(?:[/?]|$)/] },
    fetches: {
      fullUrl: false,
    },
  },
}

module.exports = nextConfig
