import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
  test: {
    include: ["test/**/*.test.mjs"],
    hookTimeout: 30_000,
    testTimeout: 10_000,
    fileParallelism: false,
  },
});
