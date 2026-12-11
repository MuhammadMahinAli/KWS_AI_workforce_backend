import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: "./tests/mongo.ts",
    setupFiles: ["./tests/setup.ts"],
    maxWorkers: 2,
    hookTimeout: 60000,
    testTimeout: 15000,
    restoreMocks: true,
  },
});
