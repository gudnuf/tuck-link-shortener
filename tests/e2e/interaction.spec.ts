// PLAN.md §3 visual goals and §8 E2E: layout, keyboard, double submit, pending
// control, failed request recovery, the alias prefix.
import { aliasField, create, expect, field, formError, rowFor, serverRowsFor, shorten, tabKey, test, uniqueUrl } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("the URL field and Shorten are visible without scrolling", async ({ page }) => {
  await expect(field(page)).toBeInViewport();
  await expect(shorten(page)).toBeInViewport();
});

test("a 2,000-character URL causes no horizontal overflow", async ({ page }, info) => {
  const base = uniqueUrl(info);
  const long = `${base}/${"a".repeat(2000 - base.length - 1)}`;
  expect(long).toHaveLength(2000);
  await create(page, long);
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
});

test("keyboard only: every stop shows focus, Enter creates, Copy takes focus", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  // Tab from the top of the page to the URL field, then to Shorten.
  for (let i = 0; i < 10 && !(await field(page).evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press(tabKey(page));
  }
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(destination);
  for (let i = 0; i < 10 && !(await shorten(page).evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press(tabKey(page));
    const visible = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const s = getComputedStyle(el);
      return el === document.body || (s.outlineStyle !== "none" && s.outlineWidth !== "0px") || s.boxShadow !== "none";
    });
    expect(visible, "focused element shows a focus indicator").toBe(true);
  }
  await expect(shorten(page)).toBeFocused();
  await page.keyboard.press("Enter");
  const row = rowFor(page, destination);
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("button", { name: "Copy" })).toBeFocused();
});

test("a rapid double submit creates exactly one row", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  const posts: Promise<unknown>[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(r.response());
  });
  await field(page).fill(destination);
  await shorten(page).dblclick();
  await field(page).press("Enter");
  await expect(rowFor(page, destination)).toHaveCount(1);
  await Promise.all(posts);
  expect(await serverRowsFor(page, destination)).toBe(1);
});

test("a slow create shows a pending control readable from its first frame, then restores it", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/links", async (route) => {
    if (route.request().method() === "POST") await gate;
    await route.fallback();
  });
  // Contrast of the label against the pill, read one frame after it goes pending.
  await page.evaluate(() => {
    const lum = (rgb: string) => {
      const [r, g, b] = rgb.match(/[\d.]+/g)!.slice(0, 3).map((v) => {
        const c = Number(v) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    document.addEventListener("htmx:beforeRequest", () =>
      requestAnimationFrame(() => {
        const cs = getComputedStyle(document.querySelector("#create-form button[type=submit]")!);
        const [hi, lo] = [lum(cs.color), lum(cs.backgroundColor)].sort((a, b) => b - a);
        (window as unknown as { pill: number }).pill = (hi + 0.05) / (lo + 0.05);
      }),
    );
  });
  await field(page).fill(destination);
  await shorten(page).click();

  const form = page.locator("#create-form");
  await expect(shorten(page)).toHaveText("Shortening…");
  await expect(shorten(page)).toBeDisabled();
  await expect(form).toHaveAttribute("aria-busy", "true");
  await expect(form).toHaveAttribute("data-state", "pending");
  await expect(rowFor(page, destination)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { pill?: number }).pill)).toBeGreaterThan(3);
  await expect(form).not.toHaveAttribute("hx-disabled-elt", /.*/);

  release();
  await expect(rowFor(page, destination)).toHaveCount(1);
  await expect(shorten(page)).toHaveText("Shorten");
  await expect(shorten(page)).toBeEnabled();
  await expect(page.locator("#create-form")).not.toHaveAttribute("aria-busy", /.*/);
});

test.describe("failed request", () => {
  // The aborted request is the point of this test: Chromium logs the network
  // failure and htmx logs its sendError and afterRequest events.
  test.use({ allowedConsoleErrors: /^(Failed to load resource: net::ERR_FAILED|htmx:(sendError|afterRequest)\b.*)$/ });

  test("restores the control, shows an error, adds no row, and a retry succeeds", async ({ page }, info) => {
    const destination = uniqueUrl(info);
    await page.route("**/links", (route) =>
      route.request().method() === "POST" ? route.abort("failed") : route.fallback(),
    );
    await field(page).fill(destination);
    await shorten(page).click();
    await expect(formError(page)).toContainText("Could not reach Tuck");
    await expect(shorten(page)).toHaveText("Shorten");
    await expect(shorten(page)).toBeEnabled();
    await expect(field(page)).toHaveValue(destination);
    await expect(rowFor(page, destination)).toHaveCount(0);
    expect(await serverRowsFor(page, destination)).toBe(0);

    await page.unroute("**/links");
    await shorten(page).click();
    await expect(rowFor(page, destination)).toHaveCount(1);
    expect(await serverRowsFor(page, destination)).toBe(1);
  });
});

test("clicking the server prefix or the pencil in the preview line focuses the empty alias, caret right after the prefix", async ({ page, baseURL }) => {
  // Human report: the prefix looked clickable but did nothing.
  // A native label click focuses the input; with text already typed the
  // browser puts the caret at the end, which is standard and left alone.
  await page.goto("/");
  const alias = aliasField(page);
  const line = page.locator("label", { has: alias });
  for (const target of [line.getByText(`${new URL(baseURL!).host}/`, { exact: true }), line.locator("svg")]) {
    await field(page).focus();
    await target.click();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("alias");
    expect(await alias.evaluate((el) => (el as HTMLInputElement).selectionStart)).toBe(0);
  }
});
