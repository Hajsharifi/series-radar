import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: ["node_modules/**", "e2e/**"],
    // Page-level wiring tests need a DOM; pure lib tests stay on the fast node
    // environment. Only files under a `__tests__` directory whose name ends
    // in `.dom.test.tsx` opt in.
    environmentMatchGlobs: [["src/**/__tests__/**/*.dom.test.tsx", "jsdom"]],
  },
});
