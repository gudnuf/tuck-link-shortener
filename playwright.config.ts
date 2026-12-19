// E2E config (PLAN.md §8 "Automated browser E2E"). Boots a real local Tuck on
// its own free port with a fresh temp state, plus the destination fixture.
import { defineConfig, devices, webkit } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

// The config is evaluated in the runner and again in every worker. Ports are
// picked once and passed down through the environment so all agree.
if (!process.env.TUCK_E2E_PORT || !process.env.DEST_PORT) {
  const out = execFileSync(process.execPath, ["tests/support/print-free-port.mjs", "2"], { encoding: "utf8" });
  [process.env.TUCK_E2E_PORT, process.env.DEST_PORT] = out.trim().split("\n");
}
const origin = `http://localhost:${process.env.TUCK_E2E_PORT}`;
const destination = `http://localhost:${process.env.DEST_PORT}`;

// WebKit runs only where its browser is installed; the report names the
// projects that actually ran.
const hasWebkit = (() => {
  try {
    return existsSync(webkit.executablePath());
  } catch {
    return false;
  }
})();

// These specs check server behavior and app logic that do not depend on the
// engine or the viewport. They run on chromium-desktop and on the project that
// differs from it in both (webkit-mobile, or chromium-360 without WebKit).
// Layout, motion, keyboard, share and QR specs run on every project.
const anyBrowser = /\/(a11y|errors|failure|lists|live|recovery|theme)\.spec\.ts$/;
const second = hasWebkit ? "webkit-mobile" : "chromium-360";
const only = (name: string) => (name === "chromium-desktop" || name === second ? {} : { testIgnore: anyBrowser });

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  reporter: [["list"]],
  use: {
    baseURL: origin,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium-desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        permissions: ["clipboard-read", "clipboard-write"],
      },
    },
    {
      name: "chromium-360",
      ...only("chromium-360"),
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 360, height: 640 },
        isMobile: true,
        hasTouch: true,
        permissions: ["clipboard-read", "clipboard-write"],
      },
    },
    ...(hasWebkit
      ? [
          { name: "webkit-desktop", ...only("webkit-desktop"), use: { ...devices["Desktop Safari"] } },
          { name: "webkit-mobile", use: { ...devices["iPhone 15"] } },
        ]
      : []),
  ],
  webServer: [
    {
      command: "node tests/support/serve.mjs",
      env: { TUCK_PORT: process.env.TUCK_E2E_PORT! },
      url: `${origin}/`,
      timeout: 240_000,
      reuseExistingServer: false,
      stdout: "pipe",
      // serve.mjs runs pywrangler in its own process group; a SIGTERM lets it
      // stop that group and remove the temp state (a SIGKILL would orphan it).
      gracefulShutdown: { signal: "SIGTERM", timeout: 20_000 },
    },
    {
      command: `node tests/fixtures/destination/server.mjs ${process.env.DEST_PORT}`,
      url: `${destination}/`,
      timeout: 20_000,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
  ],
});
