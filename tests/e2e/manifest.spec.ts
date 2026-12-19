// Installable web app: Chromium fetches and parses the manifest through the
// page's CSP and reports no errors. CDP is Chromium-only, so WebKit skips.
import { expect, test } from "./fixtures";

test("Chromium parses the manifest with no errors", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Page.getAppManifest is a Chromium DevTools call");
  await page.goto("/");
  const cdp = await page.context().newCDPSession(page);
  const manifest = await cdp.send("Page.getAppManifest", {});
  expect(new URL(manifest.url).pathname).toBe("/manifest.webmanifest");
  expect(manifest.errors).toEqual([]);
  expect(JSON.parse(manifest.data ?? "{}")).toMatchObject({ name: "Tuck", display: "standalone" });
});
