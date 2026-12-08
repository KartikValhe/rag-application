import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, MOCK_PORT, VITE_PORT } from "./e2e/support/env.ts";

// The browser end-to-end suite against a MOCK API (step 6b-12b): `npm run test:e2e`.
// It starts two local servers itself: the mock API (e2e/mock-api/server.ts, 127.0.0.1 only, fake data) and the Vite dev server with
// its /api proxy pointed at the mock through VITE_DEV_PROXY_TARGET (no edit of vite.config.ts). No backend, no database, no Docker,
// no model. The older smoke suite that needs the real backend is playwright.config.ts (`npm run e2e`).
process.env.MOCK_API_PORT = String(MOCK_PORT);

const common = { ...devices["Desktop Chrome"], locale: "en-IN", timezoneId: "Asia/Kolkata", colorScheme: "light" as const };

export default defineConfig({
  testDir: "./e2e/flows",
  // Traces, screenshots and videos are written here, only for a failed test. The folder is git-ignored.
  outputDir: "./e2e-results/artifacts",
  fullyParallel: false,
  workers: 1,
  // One retry in CI only (never locally). The list reporter prints "(retry #1)" and ends its log with a "flaky" section naming every
  // test that passed on its retry, so a retried pass is not hidden. The smoke config inherits this.
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"], ["html", { outputFolder: "e2e-results/report", open: "never" }]],
  use: {
    baseURL: BASE_URL,
    locale: "en-IN",
    timezoneId: "Asia/Kolkata",
    serviceWorkers: "block",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    // The desktop project runs every flow except the ones written for the phone only.
    { name: "desktop", use: { ...common, viewport: { width: 1280, height: 800 } }, grepInvert: /@phone-only/ },
    // The phone project runs the flows tagged @phone (a, d, e) and the phone-only checks (h).
    { name: "phone", use: { ...common, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, grep: /@phone/ },
  ],
  webServer: [
    {
      command: "node --experimental-strip-types --disable-warning=ExperimentalWarning e2e/mock-api/server.ts",
      url: `http://127.0.0.1:${MOCK_PORT}/__mock/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { MOCK_API_PORT: String(MOCK_PORT) },
    },
    {
      command: `node node_modules/vite/bin/vite.js --host 127.0.0.1 --port ${VITE_PORT} --strictPort`,
      url: `http://127.0.0.1:${VITE_PORT}/`,
      reuseExistingServer: false,
      timeout: 90_000,
      env: { VITE_DEV_PROXY_TARGET: `http://127.0.0.1:${MOCK_PORT}` },
    },
  ],
});
