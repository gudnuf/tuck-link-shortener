// The deployed preview host is 42 characters. Playwright cannot change the
// Host header, so these tests lay out the page the real renderer produces for
// that host (tests/unit/long_host_page.py, also checked by test_views.py) with
// the real stylesheet and script.
import { execFileSync } from "node:child_process";
import type { Locator, Page } from "@playwright/test";
import { expect, seed, test, uniqueUrl } from "./fixtures";

const HOST = "tuck-preview.example-account42.workers.dev";
const html = execFileSync("uv", ["run", "python", "-B", "tests/unit/long_host_page.py"], { encoding: "utf8" });

const box = async (target: Locator) => (await target.boundingBox())!;
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
// Width of n characters in the element's own font.
const chars = (target: Locator, n: number) =>
  target.evaluate((el, n) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = getComputedStyle(el).font;
    return ctx.measureText("0".repeat(n)).width;
  }, n);
// The end of the host shows at the end of its box. Where the host does not
// fit (always at 360px), the part cut off is its start.
async function endShows(clip: Locator, width: number) {
  const outer = await box(clip);
  const text = await box(clip.locator("bdi"));
  expect(Math.abs(text.x + text.width - (outer.x + outer.width))).toBeLessThanOrEqual(1);
  if (width === 360) expect(text.x).toBeLessThan(outer.x - 1);
  else expect(text.x).toBeLessThanOrEqual(outer.x + 0.5);
}

for (const width of [360, 1280]) {
  test.describe(`a 42-character host at ${width}px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.route("**/long-host", (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto("/long-host");
      await expect(page.locator("#theme-toggle")).toBeVisible();
    });

    test("the alias field keeps the end of the host and an input that typing never moves", async ({ page }) => {
      const prefix = page.locator(".field-prefix");
      const alias = page.locator("#alias");
      await expect(prefix).toHaveText(`${HOST}/`);
      expect(await fits(page)).toBe(true);
      await endShows(prefix, width);
      const before = [await box(prefix), await box(alias)];
      expect(before[1].width).toBeGreaterThanOrEqual((await chars(alias, 11)) - 0.5);
      // The slug starts where the host ends.
      expect(before[1].x - (before[0].x + before[0].width)).toBeLessThanOrEqual(8);
      await expect(alias).toBeInViewport({ ratio: 1 });
      await alias.fill("w".repeat(32));
      expect([await box(prefix), await box(alias)]).toEqual(before);
      expect(await fits(page)).toBe(true);
    });

    test("a row shows the whole code after a host without its scheme", async ({ page }) => {
      const short = `https://${HOST}/k3m9q2`;
      const row = page.locator("#link-1");
      const link = row.locator("a.short");
      await expect(link.locator("bdi")).toHaveText(`${HOST}/k3m9q2`);
      // The scheme is in the text for a manual copy, but takes no room.
      await expect(row.locator("[data-short-url]")).toHaveText(short);
      expect((await box(row.getByText("https://", { exact: true }))).width).toBe(0);
      await endShows(link, width);
      // The last characters of the text, the code, lie inside the link's box.
      for (const [id, code] of [["#link-1", "k3m9q2"], ["#link-2", "w".repeat(32)]]) {
        const target = page.locator(`${id} a.short`);
        const outer = await box(target);
        const text = await target.locator("bdi").evaluate((el, n) => {
          const node = el.firstChild as Text;
          const range = document.createRange();
          range.setStart(node, node.length - n);
          range.setEnd(node, node.length);
          const { left, right } = range.getBoundingClientRect();
          return { left, right };
        }, code.length);
        expect(text.left).toBeGreaterThanOrEqual(outer.x - 0.5);
        expect(text.right).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
        expect(outer.x).toBeGreaterThanOrEqual(0);
        expect(outer.x + outer.width).toBeLessThanOrEqual(width);
      }
      expect(await fits(page)).toBe(true);
      await expect(link).toHaveAttribute("href", "/links/k3m9q2");
      await expect(row.locator(".copy")).toHaveAttribute("data-copy", short);
    });
  });
}

test("localhost and a four-digit port show in full beside the slug at 360px", async ({ page, baseURL }) => {
  const host = new URL(baseURL!).host;
  test.skip(host.length > "localhost:8787".length, `the test server's port makes ${host} longer`);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  const prefix = page.locator(".field-prefix");
  await expect(prefix).toHaveText(`${host}/`);
  expect((await box(prefix.locator("bdi"))).x).toBeGreaterThanOrEqual((await box(prefix)).x - 0.5);
});

// The ticket's heading may break after the host's slash, never inside the
// code, when the code fits on a line.
test("at 360px the ticket heading keeps the code on one line", async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const code = await seed(page, uniqueUrl(info));
  await page.goto(`/links/${code}`);
  const tops = await page.locator(".ticket-title bdi").evaluate((el, n) => {
    const node = el.lastChild as Text;
    const range = document.createRange();
    range.setStart(node, node.length - n);
    range.setEnd(node, node.length);
    return [...range.getClientRects()].map((r) => Math.round(r.top));
  }, code.length);
  expect(new Set(tops).size, `${code} is on one line`).toBe(1);
  expect(await fits(page)).toBe(true);
});
