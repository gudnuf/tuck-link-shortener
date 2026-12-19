// PLAN.md §3 visual goals and §8 E2E: layout, keyboard, double submit, pending
// control, failed request recovery, refresh on return.
import { aliasDetails, create, DEST_ORIGIN, expect, field, formError, openAlias, rowFor, serverRowsFor, shorten, test, uniqueUrl } from "./fixtures";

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
    await page.keyboard.press("Tab");
  }
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(destination);
  for (let i = 0; i < 10 && !(await shorten(page).evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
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

test("a slow create shows the pending control, then restores it", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/links", async (route) => {
    if (route.request().method() === "POST") await gate;
    await route.fallback();
  });
  await field(page).fill(destination);
  await shorten(page).click();

  const form = page.locator("#create-form");
  await expect(shorten(page)).toHaveText("Shortening…");
  await expect(shorten(page)).toBeDisabled();
  await expect(form).toHaveAttribute("aria-busy", "true");
  await expect(form).toHaveAttribute("data-state", "pending");
  await expect(rowFor(page, destination)).toHaveCount(0);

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

test("returning to the tab after a click elsewhere shows the new count, keeps focus, no reload", async ({ page, context }, info) => {
  const destination = uniqueUrl(info, DEST_ORIGIN);
  const row = await create(page, destination);
  const short = (await row.locator("[data-short-url]").textContent())!.trim();
  await page.evaluate(() => ((window as unknown as { marker: number }).marker = 9));
  // htmx focuses the new Copy after the swap settles; let that land first, or
  // it can take focus back from the field below.
  await expect(row.getByRole("button", { name: "Copy" })).toBeFocused();
  await field(page).focus();

  const other = await context.newPage();
  await other.goto(short);
  await expect(other).toHaveTitle("Destination");
  await other.close();
  await page.bringToFront();
  // Headless pages never become hidden; dispatch the event a tab switch fires.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

  await expect(row.locator("[data-count]")).toHaveText("1");
  await expect(field(page)).toBeFocused();
  expect(await page.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(9);
});

test("clicking the server prefix in the alias field focuses the empty alias, caret right after the prefix", async ({ page, baseURL }) => {
  // Human report: the prefix looked clickable but did nothing.
  // A native label click focuses the input; with text already typed the
  // browser puts the caret at the end, which is standard and left alone.
  const alias = await openAlias(page);
  await field(page).focus();
  const host = new URL(baseURL!).host.replaceAll(".", "\\.");
  const prefix = aliasDetails(page).getByText(new RegExp(`^(https?://)?${host}/$`));
  await prefix.click();
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("alias");
  expect(await alias.evaluate((el) => (el as HTMLInputElement).selectionStart)).toBe(0);
});
