// PLAN.md §3 visual goals and §8 E2E: layout, keyboard, double submit, pending
// control, failed request recovery, the alias prefix.
import { aliasField, create, expect, field, formError, serverRowsFor, shorten, tabKey, test, ticketDest, uniqueUrl } from "./fixtures";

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
  // The ticket text can be present before the browser applies its stylesheet.
  await page.waitForLoadState("load");
  const stylesheet = page.locator('link[rel="stylesheet"][href="/assets/tuck.css"]');
  expect(await stylesheet.evaluate((link: HTMLLinkElement) => link.sheet !== null)).toBe(true);
  const overflow = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
});

test("keyboard only: Tab reaches Shorten, Enter opens the ticket with its heading focused", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  // Tab from the top of the page to the URL field, then to Shorten.
  for (let i = 0; i < 10 && !(await field(page).evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press(tabKey(page));
  }
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(destination);
  for (let i = 0; i < 10 && !(await shorten(page).evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press(tabKey(page));
  }
  await expect(shorten(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(ticketDest(page)).toHaveText(destination);
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
});

test("a rapid double submit creates exactly one link", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  const posts: Promise<unknown>[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(r.response());
  });
  await field(page).fill(destination);
  await shorten(page).dblclick();
  await expect(ticketDest(page)).toHaveText(destination);
  await Promise.all(posts);
  expect(await serverRowsFor(page, destination)).toBe(1);
});

test("a slow create shows a pending control readable from its first frame; Back finds it restored", async ({ page }, info) => {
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
  await expect.poll(() => page.evaluate(() => (window as unknown as { pill?: number }).pill)).toBeGreaterThan(3);
  await expect(form).not.toHaveAttribute("hx-disabled-elt", /.*/);

  release();
  await expect(ticketDest(page)).toHaveText(destination);
  // Back from the ticket, the form is ready again, not left pending.
  await page.goBack();
  await expect(shorten(page)).toHaveText("Shorten");
  await expect(shorten(page)).toBeEnabled();
  await expect(form).not.toHaveAttribute("aria-busy", /.*/);
  await expect(form).not.toHaveAttribute("data-state", /.*/);
});

test("a page restored from the back-forward cache keeps a half-typed URL", async ({ page }, info) => {
  // Tuck's pages are no-store, so neither test engine restores them from the
  // cache; the restore's pageshow event is dispatched instead.
  const typed = uniqueUrl(info);
  await field(page).fill(typed);
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(field(page)).toHaveValue(typed);
  await expect(shorten(page)).toBeEnabled();
});

test.describe("failed request", () => {
  // The aborted request is the point of this test: Chromium logs the network
  // failure and htmx logs its sendError and afterRequest events.
  test.use({ allowedConsoleErrors: /^(Failed to load resource: net::ERR_FAILED|htmx:(sendError|afterRequest)\b.*)$/ });

  test("restores the control, shows an error, saves nothing, and a retry succeeds", async ({ page }, info) => {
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
    expect(await serverRowsFor(page, destination)).toBe(0);

    await page.unroute("**/links");
    await shorten(page).click();
    await expect(ticketDest(page)).toHaveText(destination);
    expect(await serverRowsFor(page, destination)).toBe(1);
  });
});

test("clicking the label or the host prefix focuses the empty alias, caret at the start", async ({ page, baseURL }) => {
  // A native label click focuses the input; with text already typed the
  // browser puts the caret at the end, which is standard and left alone.
  const alias = aliasField(page);
  const label = page.locator("label", { has: alias });
  for (const target of [label.getByText("Alias, optional", { exact: true }), label.getByText(`${new URL(baseURL!).host}/`, { exact: true })]) {
    await field(page).focus();
    await target.click();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("alias");
    expect(await alias.evaluate((el) => (el as HTMLInputElement).selectionStart)).toBe(0);
  }
});
