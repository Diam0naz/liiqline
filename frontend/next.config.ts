import fs from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// One .env for the whole repo (local development). On Vercel, set the variables in the dashboard.
const rootEnv = path.join(__dirname, "..", ".env");
if (fs.existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const config: NextConfig = {
  // Anchor's browser build mentions `fs` in code the browser never runs.
  turbopack: { resolveAlias: { fs: { browser: "./lib/empty.ts" } } },
  transpilePackages: ["@liqline/core", "@liqline/data", "@liqline/markets"],
  env: {
    NEXT_PUBLIC_CLUSTER: process.env.NEXT_PUBLIC_CLUSTER ?? "devnet",
    NEXT_PUBLIC_RPC_URL: process.env.NEXT_PUBLIC_RPC_URL ?? "",
  },
};
export default config;
