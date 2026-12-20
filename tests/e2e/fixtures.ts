// Shared E2E fixtures: fail any test that logs a console error or throws a page
// error, plus small helpers that drive the UI through accessible locators.
import { test as base, expect, type Page, type TestInfo } from "@playwright/test";

// Chromium logs every non-2xx response as "Failed to load resource". 404, 409
// and 422 are designed responses (missing link, taken alias, invalid input),
// not application errors.
const DESIGNED_STATUS = /^Failed to load resource: the server responded with a status of (404|409|422)\b/;

// A test that provokes an error on purpose names it with allowedConsoleErrors.
// (One RegExp, not an array: test.use reads an array as [value, options].)
export const test = base.extend<{ allowedConsoleErrors: RegExp | null; consoleGuard: void }>({
  allowedConsoleErrors: [null, { option: true }],
  consoleGuard: [
    async ({ context, page, allowedConsoleErrors }, use) => {
      const problems: string[] = [];
      const watch = (p: Page) => {
        p.on("console", (m) => {
          const text = m.text();
          if (m.type() !== "error" || DESIGNED_STATUS.test(text)) return;
          if (allowedConsoleErrors?.test(text)) return;
          problems.push(`console.error on ${p.url()}: ${text}`);
        });
        // The stack names the script that threw. WebKit reports an exception from
        // Playwright's own injected listeners as a page error too, and only the
        // frames tell that apart from Tuck's code.
        p.on("pageerror", (e) => problems.push(`pageerror on ${p.url()}: ${e.stack || e.message}`));
      };
      watch(page);
      context.on("page", watch);
      await use();
      expect(problems, "no console or page errors").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export const DEST_ORIGIN = `http://localhost:${process.env.DEST_PORT}`;

// A destination no other test (or project) uses, so rows can be found by text.
export function uniqueUrl(info: TestInfo, base = "https://example.com"): string {
  const salt = `${info.project.name}-${info.workerIndex}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  return `${base}/e2e/${salt}`;
}

// An alias no other test (or project) takes: the project names differ in length.
export const uniqueAlias = (info: TestInfo) =>
  `a${Date.now().toString(36)}${info.workerIndex}${info.project.name.length}`;

// Safari's Tab skips buttons and links unless "Press Tab to highlight each
// item" is on; Option+Tab reaches every control, as Tab does elsewhere.
export const tabKey = (page: Page) => (page.context().browser()?.browserType().name() === "webkit" ? "Alt+Tab" : "Tab");

// Resolves when every finite animation has ended. A cancelled animation
// rejects its `finished` promise (WebKit cancels the row's on a list update),
// which is as settled as a finished one.
export const settled = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    ),
  );

// Resolves after two animation frames: whatever the last change set off has painted.
export const frames = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

// The page scrolls no wider than its viewport.
export const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

// A PNG's pixels as RGBA, decoded in a blank page: Tuck's CSP refuses data: images.
export async function pngPixels(page: Page, png: Buffer) {
  const blank = await page.context().newPage();
  const pixels = await blank.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const ctx = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    return { width: img.width, height: img.height, data: [...ctx.getImageData(0, 0, img.width, img.height).data] };
  }, `data:image/png;base64,${png.toString("base64")}`);
  await blank.close();
  return pixels;
}

// One pixel of the page, as [r, g, b].
export const rgbAt = async (page: Page, x: number, y: number) =>
  (await pngPixels(page, await page.screenshot({ clip: { x, y, width: 1, height: 1 } }))).data.slice(0, 3);

export const field = (page: Page) => page.getByLabel("Long URL");
export const shorten = (page: Page) => page.getByRole("button", { name: /^(Shorten|Shortening…)$/ });
export const formError = (page: Page) => page.locator("#form-error");
export const rowFor = (page: Page, destination: string) =>
  page.locator("#links").getByRole("row").filter({ hasText: destination });

// "Alias, optional", named with the host prefix its label also holds.
export const aliasField = (page: Page) => page.getByRole("textbox", { name: /^Alias, optional / });

// The ticket page: its destination, and its short URL as text.
export const ticketDest = (page: Page) => page.locator(".ticket-dest dd");
export const ticketShort = async (page: Page) => (await page.locator(".ticket [data-short-url]").textContent())!.trim();

// Create through the real form; resolves once the new link's ticket shows
// and has loaded. The ticket text shows while the page still loads; app.js
// drops ?created=1 once it runs, and it runs only after the stylesheet applies.
export async function create(page: Page, destination: string, alias?: string) {
  await field(page).fill(destination);
  if (alias !== undefined) await aliasField(page).fill(alias);
  await shorten(page).click();
  await expect(ticketDest(page)).toHaveText(destination);
  await expect(page).toHaveURL(/\/links\/[a-z0-9-]+$/);
}

// Create through the form, then open the page of every link (the home page
// shows only the five newest, which other workers' links push out); resolves
// with the new row.
export async function createRow(page: Page, destination: string, alias?: string) {
  await create(page, destination, alias);
  await page.goto("/links");
  const row = rowFor(page, destination);
  await expect(row).toHaveCount(1);
  return row;
}

// Create over HTTP, without the UI; resolves with the code.
export async function seed(page: Page, destination: string, alias = "", origin = ""): Promise<string> {
  const res = await page.request.post(`${origin}/links`, { form: { url: destination, alias }, maxRedirects: 0 });
  expect(res.status()).toBe(303);
  return res.headers().location!.match(/^\/links\/([a-z0-9-]+)\?created=1$/)![1];
}

// Server truth, independent of what the page currently shows.
export async function serverRowsFor(page: Page, destination: string, origin = ""): Promise<number> {
  // /links, the page of every link: the home page shows only the five newest.
  const res = await page.request.get(`${origin}/links`, { maxRedirects: 0 });
  expect(res.status()).toBe(200);
  const html = await res.text();
  const escaped = destination.replaceAll("&", "&amp;");
  return html.split(`title="${escaped}"`).length - 1;
}
