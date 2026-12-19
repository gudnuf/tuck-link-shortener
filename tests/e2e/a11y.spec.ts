// axe at WCAG 2.1 AA on every main page state, in both themes. A private server
// keeps the empty state empty; the theme comes from the cookie, as for a user.
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { aliasField, create, expect, field, formError, shorten, test, uniqueUrl } from "./fixtures";
import { startOwnServer, type OwnServer } from "./own-server";

const THEMES = ["light", "dark"] as const;

async function violations(page: Page) {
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
    test(`${theme}: the ticket, the list, the error states and the 404 have no violations`, async ({ page }, info) => {
      await useTheme(page, theme);
      await page.goto(`${tuck.origin}/`);
      await expect(page.locator("html")).toHaveClass(`theme-${theme}`);
      await create(page, uniqueUrl(info));
      expect.soft(await violations(page), `ticket, ${theme}`).toEqual([]);
      if (await page.locator(".save-more").isVisible()) {
        await page.locator(".save-more").click();
        await expect(page.locator("#save-menu")).toBeVisible();
        expect.soft(await violations(page), `save menu, ${theme}`).toEqual([]);
        await page.keyboard.press("Escape");
      }

      await page.getByRole("link", { name: "Links" }).click();
      await expect(page.locator("#links tbody").getByRole("row")).not.toHaveCount(0);
      expect.soft(await violations(page), `with rows, ${theme}`).toEqual([]);

      await field(page).fill("not a url");
      await shorten(page).click();
      await expect(formError(page)).not.toBeEmpty();
      expect.soft(await violations(page), `error, ${theme}`).toEqual([]);

      await field(page).fill(uniqueUrl(info));
      await aliasField(page).fill("links");
      await shorten(page).click();
      await expect(formError(page)).toHaveText("That alias is reserved. Try another.");
      expect.soft(await violations(page), `alias error, ${theme}`).toEqual([]);

      await page.goto(`${tuck.origin}/no-such-code`);
      await expect(page.locator("html")).toHaveClass(`theme-${theme}`);
      expect.soft(await violations(page), `404, ${theme}`).toEqual([]);
    });
  }
});
