// Theme toggle (contract.html "theme"): the cookie carries an explicit choice,
// the server sets the <html> class from it, and the toggle's label never
// changes; aria-pressed alone says whether dark is on.
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";

const html = (page: Page) => page.locator("html");
const toggle = (page: Page) => page.getByRole("button", { name: "Dark theme", exact: true });
const themeCookie = async (page: Page) =>
  (await page.context().cookies()).find((c) => c.name === "theme")?.value ?? null;

test.describe("system prefers light", () => {
  test.use({ colorScheme: "light" });

  test("the toggle flips the class, the cookie and aria-pressed, and the choice survives a reload", async ({ page }) => {
    await page.goto("/");
    await expect(html(page)).not.toHaveClass(/theme-(light|dark)/);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    expect(await themeCookie(page)).toBeNull();

    await toggle(page).click();
    await expect(html(page)).toHaveClass("theme-dark");
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
    expect(await themeCookie(page)).toBe("dark");

    await page.reload();
    await expect(html(page)).toHaveClass("theme-dark");
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");

    await toggle(page).click();
    await expect(html(page)).toHaveClass("theme-light");
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    expect(await themeCookie(page)).toBe("light");

    await page.reload();
    await expect(html(page)).toHaveClass("theme-light");
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("system prefers dark", () => {
  test.use({ colorScheme: "dark" });

  test("with no cookie the toggle reads pressed; a theme=light cookie wins over the system", async ({ page, context, baseURL }) => {
    await page.goto("/");
    await expect(html(page)).not.toHaveClass(/theme-(light|dark)/);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");

    await context.addCookies([{ name: "theme", value: "light", url: baseURL! }]);
    await page.reload();
    await expect(html(page)).toHaveClass("theme-light");
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  });
});
