import { defineConfig } from "@playwright/test";

const preview = process.env.ORBIT_PREVIEW === "1";
const baseURL = preview ? "http://127.0.0.1:3031" : "http://127.0.0.1:3030";

export default defineConfig({
  testDir: "./orbit/e2e",
  use: { baseURL, channel: "chrome", trace: "retain-on-failure", serviceWorkers: "block" },
  workers: 2,
  timeout: 40_000,
  expect: { timeout: 8_000 },
  webServer: {
    command: preview
      ? "PORT=3031 npm run start -w web"
      : "npm run dev -w web -- --hostname 127.0.0.1 --port 3030",
    url: baseURL,
    reuseExistingServer: !preview && !process.env.CI,
  },
});
