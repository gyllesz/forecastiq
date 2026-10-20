import path from "node:path";

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactCompiler: true,
  // Lockfiles exist further up the tree, so pin the root or Turbopack infers the wrong one.
  turbopack: {
    root: path.resolve(__dirname),
  },
};

export default nextConfig;
