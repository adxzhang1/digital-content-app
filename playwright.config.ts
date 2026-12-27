import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:3030";

export default defineConfig({
  testDir: "./e2e",
  use: { baseURL, channel: "chrome", trace: "retain-on-failure" },
  workers: 2,
  timeout: 40_000,
  expect: { timeout: 8_000 },
  webServer: {
    command: "npm run dev -w web -- --hostname 127.0.0.1 --port 3030",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
