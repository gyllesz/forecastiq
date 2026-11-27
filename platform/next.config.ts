import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

// This app sits in platform/ of a repository whose root has its own package.json and lockfile.
// Without an explicit root, Turbopack picks the repository root and resolves packages from
// there, which fails when only platform/ has its dependencies installed (as in CI).
const here = fileURLToPath(new URL(".", import.meta.url));

const nextConfig: NextConfig = {
  devIndicators: false,
  // Set only by the Docker build: a self-contained server folder keeps the image small.
  // Unset, `next start` works as before.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  outputFileTracingRoot: here,
  turbopack: {
    root: here,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
