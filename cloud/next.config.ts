import path from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

// `next dev` and `next build` run from cloud/ (pnpm --filter runs scripts in the package folder).
const cloudDir = process.cwd();
const repoDir = path.resolve(cloudDir, "..");

/**
 * Dev only: Turbopack watches its root, which it otherwise infers as the repo root. That holds
 * agent worktrees (`.claude/**`) and every other package's build output, whose churn makes the
 * dev server recompile all the time. So the root is narrowed to cloud/, and the folders its
 * symlinked dependencies resolve into are added back as extra roots: the two workspace packages
 * it imports and the root node_modules (pnpm's store). `next build` keeps the default root.
 */
const devRoots: NextConfig = {
  turbopack: { root: cloudDir },
  experimental: {
    turbopackAdditionalRoots: {
      shared: { path: path.join(repoDir, "shared") },
      "tennis-wrapper": { path: path.join(repoDir, "tennis-wrapper") },
      "root-node-modules": { path: path.join(repoDir, "node_modules") },
    },
  },
};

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
        // The download page and its image route: never indexed, never cached, no referrer.
        source: "/p/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
      {
        source: "/admin/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Cache-Control", value: "no-store" },
        ],
      },
      // /play's headers (CSP frame-src for the game, no-store) are set in src/proxy.ts at request
      // time, because the play host's "/" is rewritten to /play.
      {
        // A PlayCanvas export self-hosted in public/game/ (TENNIS_GAME_URL=/game/index.html) is
        // framed by /play on this origin, so it may be framed by this origin only; this replaces
        // the site-wide DENY for these files.
        source: "/game/:path*",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
    ];
  },
};

export default function config(phase: string): NextConfig {
  return phase === PHASE_DEVELOPMENT_SERVER ? { ...nextConfig, ...devRoots } : nextConfig;
}
