// Polish round: where focus and messages land after an alias error, and
// feedback that used to be missing or to flicker.
import type { Page } from "@playwright/test";
import { create, expect, field, formError, aliasField, shorten, tabKey, test, uniqueUrl } from "./fixtures";

test("an alias error puts focus in the alias field and describes it with the message", async ({ page }, info) => {
  await page.goto("/");
  await field(page).fill(uniqueUrl(info));
  await aliasField(page).fill("links");
  await shorten(page).click();
  await expect(formError(page)).toContainText("That alias is reserved");
  const alias = page.locator("#alias");
  await expect(alias).toBeFocused();
  await expect(alias).toHaveAccessibleDescription(/That alias is reserved/);
});

test.describe("first paint", () => {
  test("the logo shakes once on load unless motion is reduced", async ({ page }) => {
    await page.addInitScript(() => {
      document.addEventListener("animationstart", (event) => {
        if (event.animationName === "tuck-shake") console.log("tuck-shake");
      });
    });
    let shakes = 0;
    page.on("console", (message) => { if (message.text() === "tuck-shake") shakes++; });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    await expect.poll(() => shakes).toBe(1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await expect(page.locator(".mark")).toHaveCSS("animation-name", "none");
    expect(shakes).toBe(1);
  });

  test("the page content is opaque and still from the first frame", async ({ page }) => {
    await page.addInitScript(() => {
      new MutationObserver((_, o) => {
        const main = document.querySelector("main");
        if (!main) return;
        o.disconnect();
        // The first frame comes only after the stylesheet has applied.
        requestAnimationFrame(() => {
          const cs = getComputedStyle(main);
          (window as unknown as { first: string }).first = `${cs.opacity} ${cs.transform} ${main.getAnimations().length}`;
        });
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto("/");
    await expect.poll(() => page.evaluate(() => (window as unknown as { first?: string }).first)).toBe("1 none 0");
  });

  test("slow scripts do not move the footer controls", async ({ page }) => {
    await page.route("**/assets/app.js", async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    // Deferred scripts hold back DOMContentLoaded, so measure before it.
    await page.goto("/", { waitUntil: "commit" });
    const source = page.getByRole("link", { name: "Source on GitHub", exact: true });
    await expect(source).toBeVisible();
    // A box read before the stylesheet arrives is the unstyled layout.
    await expect(source).toHaveCSS("min-height", "44px");
    await expect(page.locator("#theme-toggle")).toBeHidden();
    const before = (await source.boundingBox())!.x;
    await expect(page.locator("#theme-toggle")).toBeVisible();
    expect((await source.boundingBox())!.x).toBe(before);
  });

  test("the header uses the favicon and tap targets are at least 44px", async ({ page }, info) => {
    await page.goto("/");
    await create(page, uniqueUrl(info));
    const brand = page.getByRole("link", { name: "Tuck", exact: true });
    await expect(brand).toHaveAttribute("href", "/");
    const initial = await brand.locator(".brand-name").evaluate((el) => getComputedStyle(el, "::first-letter").fontSize);
    expect(initial).toBe("0px");
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/favicon.svg");
    await expect(page.locator('.mark use[href="/favicon.svg#ink"]')).toBeVisible();
    await expect(page.locator('.mark use[href="/favicon.svg#stem"]')).toBeVisible();
    await expect(page.locator('.mark use[href="/favicon.svg#corner"]')).toBeVisible();
    // The header is the brand alone. The footer holds the theme toggle, then
    // the GitHub mark, named for screen readers.
    await expect(page.locator(".site-header").locator("a, button")).toHaveCount(1);
    const footer = page.locator(".site-footer");
    expect(await footer.locator("a, button").evaluateAll((els) =>
      els.map((el) => el.getAttribute("aria-label")))).toEqual(["Dark theme", "Source on GitHub"]);
    const source = page.getByRole("link", { name: "Source on GitHub", exact: true });
    await expect(source).toHaveAttribute("href", "https://github.com/gudnuf/tuck-link-shortener");
    await expect(source).toHaveText("");
    await expect(source.locator("svg.github-mark")).toBeVisible();
    const box = (await source.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  });
});

// htmx applies autofocus when the swap settles, 20 ms after the swap by
// default. A MutationObserver runs before the next paint, so it sees what
// has focus on the first frame that shows the change: keys typed from then
// on must land where the swap puts focus, not where focus was before.
async function focusOnFirstFrame(page: Page, shown: string) {
  await page.evaluate((sel) => {
    const w = window as unknown as { focusSeen?: string };
    new MutationObserver((_, observer) => {
      const el = document.querySelector(sel);
      if (!el?.textContent?.trim()) return;
      observer.disconnect();
      const active = document.activeElement;
      w.focusSeen = active?.id || active?.getAttribute("aria-label") || active?.tagName;
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  }, shown);
  return () => page.evaluate(() => (window as unknown as { focusSeen?: string }).focusSeen);
}

test("focus is on the field at fault on the first frame that shows the error", async ({ page }, info) => {
  await page.goto("/");
  await field(page).fill(uniqueUrl(info));
  await aliasField(page).fill("links");
  const seen = await focusOnFirstFrame(page, "#form-error");
  await field(page).press("Enter");
  await expect(formError(page)).toContainText("reserved");
  expect(await seen()).toBe("alias");
});

// The footer: the theme toggle, then the GitHub mark, whose icon ends at the
// column's right edge on a phone and a desktop. Without JS the toggle stays
// hidden and the mark stands alone in the same place. There is no About.
for (const javaScriptEnabled of [true, false]) {
  test.describe(`${javaScriptEnabled ? "with" : "without"} JS`, () => {
    test.use({ javaScriptEnabled });
    for (const width of [360, 1280]) {
      test(`at ${width}px the footer holds the theme toggle, then the GitHub mark, on the right`, async ({ page }) => {
        await page.setViewportSize({ width, height: 720 });
        await page.goto("/links");
        const footer = page.locator(".site-footer");
        expect(await footer.locator("a, button").evaluateAll((els) => els
          .filter((el) => el.checkVisibility())
          .map((el) => el.getAttribute("aria-label")))).toEqual(
          javaScriptEnabled ? ["Dark theme", "Source on GitHub"] : ["Source on GitHub"]);
        await expect(page.getByRole("button", { name: "About" })).toHaveCount(0);
        const edge = await footer.evaluate((el) =>
          el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight));
        const mark = (await footer.locator(".github-mark").boundingBox())!;
        expect(Math.abs(mark.x + mark.width - edge), "the mark ends at the column's edge").toBeLessThanOrEqual(1);
        if (javaScriptEnabled) {
          const toggle = (await page.locator("#theme-toggle").boundingBox())!;
          expect(toggle.x + toggle.width).toBeLessThanOrEqual(mark.x);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      });
    }
  });
}

// The two footer icons read as one set: the same muted grey at rest, ink on
// hover and on keyboard focus.
test("the theme toggle and the GitHub mark share one grey at rest, on hover and on focus", async ({ page }) => {
  await page.goto("/");
  const toggle = page.locator("#theme-toggle");
  const mark = page.locator(".source-link");
  await expect(toggle).toBeVisible();
  const muted = await page.locator(".site-footer").evaluate((el) => getComputedStyle(el).color);
  const ink = await page.locator("body").evaluate((el) => getComputedStyle(el).color);
  expect(muted).not.toBe(ink);
  for (const icon of [toggle, mark]) {
    await page.mouse.move(0, 0);
    await expect(icon).toHaveCSS("color", muted);
    await icon.hover();
    await expect(icon).toHaveCSS("color", ink);
  }
  await page.mouse.move(0, 0);
  await mark.focus();
  await page.keyboard.press(`Shift+${tabKey(page)}`);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveCSS("color", ink);
  await page.keyboard.press(tabKey(page));
  await expect(mark).toBeFocused();
  await expect(mark).toHaveCSS("color", ink);
});
