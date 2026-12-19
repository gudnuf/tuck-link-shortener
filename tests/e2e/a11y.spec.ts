// axe at WCAG 2.1 AA on every main page state, in both themes. A private server
// keeps the empty state empty; the theme comes from the cookie, as for a user.
import type { Page } from "@playwright/test";
import { create, expect, field, formError, shorten, test, uniqueUrl, violations } from "./fixtures";
import { startOwnServer, type OwnServer } from "./own-server";

const THEMES = ["light", "dark"] as const;

test.describe("accessibility", () => {

  let tuck: OwnServer;
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    tuck = await startOwnServer();
  });
  test.afterAll(async () => {
    await tuck?.stop();
  });

  const useTheme = (page: Page, theme: string) =>
    page.context().addCookies([{ name: "theme", value: theme, url: tuck.origin }]);

  // Runs first, before any test creates a row on this server.
  test("the empty page has no violations in either theme", async ({ page }) => {
    for (const theme of THEMES) {
      await useTheme(page, theme);
      await page.goto(`${tuck.origin}/`);
      await expect(page.locator("html")).toHaveClass(`theme-${theme}`);
      await expect(page.locator("#links").getByRole("row")).toHaveCount(0);
      expect.soft(await violations(page), `empty, ${theme}`).toEqual([]);
    }
  });

  for (const theme of THEMES) {
    test(`${theme}: the list, the error state and the 404 have no violations`, async ({ page }, info) => {
      await useTheme(page, theme);
      await page.goto(`${tuck.origin}/`);
      await expect(page.locator("html")).toHaveClass(`theme-${theme}`);
      await create(page, uniqueUrl(info));
      expect.soft(await violations(page), `with rows, ${theme}`).toEqual([]);

      await field(page).fill("not a url");
      await shorten(page).click();
      await expect(formError(page)).not.toBeEmpty();
      expect.soft(await violations(page), `error, ${theme}`).toEqual([]);

      await page.goto(`${tuck.origin}/no-such-code`);
      await expect(page.locator("html")).toHaveClass(`theme-${theme}`);
      expect.soft(await violations(page), `404, ${theme}`).toEqual([]);
    });
  }
});
