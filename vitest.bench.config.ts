import { defineConfig } from "vitest/config";
// Opt-in benchmarks only. Never included by the functional config.
export default defineConfig({
  test: { include: ["packages/*/bench/**/*.bench.test.ts"], fileParallelism: false, env: { WOS_MOCK_MODE: "1" } },
});
