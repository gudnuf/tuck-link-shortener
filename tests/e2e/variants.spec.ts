// PLAN.md §8 E2E variants: JS disabled, reduced motion, View Transitions removed.
import { create, expect, field, formError, rowFor, shorten, test, uniqueUrl } from "./fixtures";

test.describe("JS disabled", () => {
  test.use({ javaScriptEnabled: false });

  test("POST redirects to /?created= with the row marked and its short link focused; Refresh lands on /", async ({ page }, info) => {
    const destination = uniqueUrl(info);
    const home = await page.goto("/");
    // The form posts under the page's own headers: a Referrer-Policy of
    // no-referrer would send Origin: null here, which Tuck refuses with 403.
    expect(home!.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(home!.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
    const posted = page.waitForResponse((r) => r.url().endsWith("/links") && r.request().method() === "POST");
    await field(page).fill(destination);
    await shorten(page).click();
    expect((await posted).status()).toBe(303);
    await expect(page).toHaveURL(/\/\?created=[a-km-np-z2-9]{6}$/);
    const row = rowFor(page, destination);
    await expect(row).toHaveAttribute("data-state", "just-created");
    await expect(row).toContainText("Just created");
    await expect(row.locator("[data-count]")).toHaveText("0");
    // Copy needs JS, so it is hidden and the short link takes the hand-off focus.
    await expect(row.locator("[data-copy]")).toBeHidden();
    await expect(row.getByRole("link", { name: /\(opens in a new tab\)$/ })).toBeFocused();
    await page.locator("#refresh").click();
    await expect(page).toHaveURL(/:\d+\/$/);
    await expect(row).not.toHaveAttribute("data-state", /.*/);
  });

  test("an error re-renders the form and focuses the field; loading /links then lands on /", async ({ page }) => {
    await page.goto("/");
    await field(page).fill("ftp://example.com");
    await shorten(page).click();
    await expect(page).toHaveURL(/\/links$/);
    await expect(formError(page)).toContainText("Use an http or https link");
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("ftp://example.com");
    await page.goto(page.url());
    await expect(page).toHaveURL(/\/$/);
    await expect(field(page)).toBeVisible();
  });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("no animations run and the result is the same", async ({ page }, info) => {
    await page.goto("/");
    const row = await create(page, uniqueUrl(info));
    await expect(row).toHaveAttribute("data-state", "just-created");
    await expect(row.getByRole("button", { name: "Copy" })).toBeFocused();
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });
});

test.describe("View Transitions removed", () => {
  test("the result is the same, applied instantly", async ({ page }, info) => {
    await page.addInitScript(() => {
      delete (Document.prototype as { startViewTransition?: unknown }).startViewTransition;
    });
    await page.goto("/");
    expect(await page.evaluate(() => "startViewTransition" in document)).toBe(false);
    const row = await create(page, uniqueUrl(info));
    await expect(row).toHaveAttribute("data-state", "just-created");
    await expect(row.locator("[data-count]")).toHaveText("0");
    await expect(row.getByRole("button", { name: "Copy" })).toBeFocused();
    await expect(page.locator("#announce")).toHaveText("Short link created");
  });
});
