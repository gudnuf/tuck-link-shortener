// Shared E2E fixtures: fail any test that logs a console error or throws a page
// error, plus small helpers that drive the UI through accessible locators.
import AxeBuilder from "@axe-core/playwright";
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

export const field = (page: Page) => page.getByLabel("Long URL");
export const shorten = (page: Page) => page.getByRole("button", { name: /^(Shorten|Shortening…)$/ });
export const formError = (page: Page) => page.locator("#form-error");
export const rowFor = (page: Page, destination: string) =>
  page.locator("#links").getByRole("row").filter({ hasText: destination });

// The folded alias section, found by the input it holds rather than by class.
export const aliasDetails = (page: Page) => page.locator("details").filter({ has: page.locator("#alias") });

export async function openAlias(page: Page) {
  const details = aliasDetails(page);
  if (!(await details.evaluate((d) => (d as HTMLDetailsElement).open))) {
    await page.locator("summary", { hasText: "Custom alias (optional)" }).click();
  }
  return page.getByRole("textbox", { name: "Custom alias (optional)" });
}

// Create through the real form; resolves with the new row.
export async function create(page: Page, destination: string, alias?: string) {
  await field(page).fill(destination);
  if (alias !== undefined) await (await openAlias(page)).fill(alias);
  await shorten(page).click();
  const row = rowFor(page, destination);
  await expect(row).toHaveCount(1);
  return row;
}

// Server truth, independent of what the page currently shows.
export async function serverRowsFor(page: Page, destination: string): Promise<number> {
  const res = await page.request.get("/", { maxRedirects: 0 });
  const html = await res.text();
  const escaped = destination.replaceAll("&", "&amp;");
  return html.split(`title="${escaped}"`).length - 1;
}

// axe at WCAG 2.1 AA, as { id, impact, nodes } per violation.
export async function violations(page: Page) {
  // Entry animations fade text in; mid-fade colors fail contrast that the
  // settled page passes. Wait for every finite animation to end first.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    ),
  );
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  return violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => n.target.join(" ")) }));
}
