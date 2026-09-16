import type { NextConfig } from "next";
import { resolvePublicConfig } from "./public-config.mjs";

const nextConfig: NextConfig = {
  // Standalone output for Electron production builds
  output: "standalone",
  devIndicators: false,
  env: resolvePublicConfig(process.env),
};

export default nextConfig;
