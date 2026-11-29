import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Same ceiling as the root config. Without it this project fell back to
    // Vitest's 5s default, and the megabyte approval-text cases in
    // threadRequests.test.ts (about 1s locally) timed out on shared CI runners.
    hookTimeout: 60_000,
    testTimeout: 60_000,
    setupFiles: [
      "../shared/src/testing/longTempDir.ts",
      "../shared/src/testing/providerEnv.ts",
      "../shared/src/testing/gitEnv.ts",
    ],
  },
});
