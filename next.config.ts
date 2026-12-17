import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // ناتج مستقل لتشغيل المنصة داخل Docker على CranL
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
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
