import type { NextConfig } from "next";

const security = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  // Browsers ignore this over plain HTTP, so a local production run is unaffected.
  ...(process.env.NODE_ENV === 'production' ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }] : []),
];

// Pages read the ledger on every request, so they render dynamically (no Cache Components).
// PGlite ships WebAssembly and data files, so it is loaded with Node's require, not bundled.
const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite"],
  poweredByHeader: false,
  // The console accepts CSV uploads up to 2 MB; the default Server Action limit is 1 MB. The extra covers multipart framing.
  experimental: { serverActions: { bodySizeLimit: '2200kb' } },
  async headers() {
    return [
      { source: '/:path*', headers: security },
      // Pages get their policy, with a nonce, from proxy.ts. API responses are data and need nothing at all.
      { source: '/api/:path*', headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'none'; base-uri 'none'" }] },
    ];
  },
};

export default nextConfig;
