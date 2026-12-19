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
        p.on("pageerror", (e) => problems.push(`pageerror on ${p.url()}: ${e.message}`));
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

export const field = (page: Page) => page.getByLabel("Long URL");
export const shorten = (page: Page) => page.getByRole("button", { name: /^(Shorten|Shortening…)$/ });
export const formError = (page: Page) => page.locator("#form-error");
export const rowFor = (page: Page, destination: string) =>
  page.locator("#links").getByRole("row").filter({ hasText: destination });

// The slug of the "Your link" preview line, found by its accessible name.
export const aliasField = (page: Page) => page.getByRole("textbox", { name: /custom alias \(optional/ });

// Create through the real form; resolves with the new row.
export async function create(page: Page, destination: string, alias?: string) {
  await field(page).fill(destination);
  if (alias !== undefined) await aliasField(page).fill(alias);
  await shorten(page).click();
  const row = rowFor(page, destination);
  await expect(row).toHaveCount(1);
  // The fresh form swaps in out of band and can land after the row; a fill
  // before it lands is lost with the old form.
  await expect(field(page)).toHaveValue("");
  return row;
}

// Server truth, independent of what the page currently shows.
export async function serverRowsFor(page: Page, destination: string): Promise<number> {
  const res = await page.request.get("/", { maxRedirects: 0 });
  const html = await res.text();
  const escaped = destination.replaceAll("&", "&amp;");
  return html.split(`title="${escaped}"`).length - 1;
}
