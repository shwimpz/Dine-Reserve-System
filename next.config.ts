import type { NextConfig } from "next";

const config: NextConfig = {
  devIndicators: false,
  async rewrites() {
    return {
      beforeFiles:
        process.env.NODE_ENV === "production"
          ? [{ source: "/", destination: "/preview-assets/index.html" }]
          : [],
      afterFiles: [],
      fallback: [],
    };
  },
  turbopack: { root: process.cwd() },
  outputFileTracingRoot: process.cwd(),
};
export default config;
