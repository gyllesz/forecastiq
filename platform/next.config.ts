import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // Set only by the Docker build: a self-contained server folder keeps the image small.
  // Unset, `next start` works as before.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
