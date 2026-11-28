import type { NextConfig } from "next";

// Static export: the site is plain files in S3 behind CloudFront. Live data comes from the browser
// (API Gateway for fixtures, AppSync for live scores), configured by /config.json at runtime.
const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  // Let phones on the same Wi-Fi use the dev server (private network addresses only).
  allowedDevOrigins: ["10.*.*.*", "192.168.*.*", "172.*.*.*"],
};

export default nextConfig;
