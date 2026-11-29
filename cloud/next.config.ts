import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@haier/shared", "@haier/tennis-wrapper"],
  poweredByHeader: false,
  // Don't write an AGENTS.md into the package on `next dev`.
  agentRules: false,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      {
        // The download page: never indexed, never cached, no referrer to the storage host.
        source: "/p/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
      {
        source: "/admin/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
      // /play's headers (CSP frame-src for the game origin, no-referrer, no-store) are set in
      // src/proxy.ts at request time, because the play host's "/" is rewritten to /play.
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
};

export default nextConfig;
