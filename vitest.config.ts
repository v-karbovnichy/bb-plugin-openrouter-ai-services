import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "bb-plugin-openrouter-helpers",
    include: ["**/*.test.ts"],
    exclude: ["dist/**", "node_modules/**"],
  },
});
