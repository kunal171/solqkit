import type { NextConfig } from "next";

const sponsored = process.env.SOLQKIT_SPONSORED_DEMO === "true";
const config: NextConfig = {
  output: sponsored ? undefined : "export",
  distDir: sponsored ? ".next-sponsored" : ".next",
  trailingSlash: true,
  basePath: process.env.SOLQKIT_BASE_PATH || "",
};

export default config;
