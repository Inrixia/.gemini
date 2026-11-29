import { defineConfig } from "vitest/config";
import thresholds from "./.github/coverage-thresholds.json" with { type: "json" };

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["config/plugins/claude-parity/hooks/**/*.mjs"],
      exclude: ["config/plugins/claude-parity/hooks/**/*.test.mjs"],
      reporter: ["text", "lcov", "json-summary"],
      reportsDirectory: "coverage",
      thresholds,
    },
  },
});
