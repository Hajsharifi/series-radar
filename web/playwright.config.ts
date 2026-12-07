import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  use: {
    baseURL: "http://localhost:4199",
    headless: true,
  },
  webServer: {
    command: "npm run preview -- --port 4199 --strictPort",
    url: "http://localhost:4199",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
