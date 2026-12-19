// Polish round: where focus and messages land after an alias error, and
// feedback that used to be missing or to flicker.
import type { Page } from "@playwright/test";
import { create, expect, field, formError, aliasField, shorten, test, uniqueUrl } from "./fixtures";

test("an alias error puts focus in the alias field and shows the message under it", async ({ page }, info) => {
  await page.goto("/");
  await field(page).fill(uniqueUrl(info));
  await aliasField(page).fill("links");
  await shorten(page).click();
  await expect(formError(page)).toContainText("That alias is reserved");
  const alias = page.locator("#alias");
  await expect(alias).toBeFocused();
  await expect(alias).toHaveAccessibleDescription(/That alias is reserved/);
  const aliasBox = (await alias.boundingBox())!;
  const errorBox = (await formError(page).boundingBox())!;
  expect(errorBox.y).toBeGreaterThan(aliasBox.y + aliasBox.height - 1);
  expect(errorBox.y - (aliasBox.y + aliasBox.height)).toBeLessThan(32);
});

test("the alias hint says the alias is saved in lowercase", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Saved in lowercase")).toBeVisible();
});

test("the pending Shorten pill is readable from its first frame", async ({ page }, info) => {
  await page.goto("/");
  await page.route("**/links", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await new Promise((r) => setTimeout(r, 400));
    await route.continue();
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
  await field(page).fill(uniqueUrl(info));
  await shorten(page).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { pill?: number }).pill)).toBeGreaterThan(3);
  await expect(page.locator("#create-form")).not.toHaveAttribute("hx-disabled-elt", /.*/);
});

test.describe("refresh", () => {
  test("a refresh clears the just-created highlight and badge", async ({ page }, info) => {
    await page.goto("/");
    const row = await create(page, uniqueUrl(info));
    await expect(row.getByText("Just created")).toBeVisible();
    await page.locator("#refresh").click();
    await expect(page.locator("#announce")).toHaveText(/List updated|new link/);
    await expect(row).not.toHaveAttribute("data-state", /.*/);
    await expect(row.getByText("Just created")).toBeHidden();
  });

  test("a refresh while offline says so visibly and logs no console error", async ({ page, context }) => {
    await page.goto("/");
    await context.setOffline(true);
    await page.locator("#refresh").click();
    const status = page.locator("#announce");
    await expect(status).toHaveText("Could not refresh. Check your connection and try again.");
    await expect(status).toBeInViewport();
    const box = (await status.boundingBox())!;
    expect(box.width).toBeGreaterThan(100);
    await context.setOffline(false);
    await page.locator("#refresh").click();
    // Other tests share this server, so new rows may have arrived meanwhile.
    await expect(status).toHaveText(/List updated|new link/);
    expect((await status.boundingBox())!.width).toBeLessThan(5);
  });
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

  test("slow scripts do not move the header controls", async ({ page }) => {
    await page.route("**/assets/app.js", async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    // Deferred scripts hold back DOMContentLoaded, so measure before it.
    await page.goto("/", { waitUntil: "commit" });
    const about = page.getByRole("button", { name: "About" });
    await expect(about).toBeVisible();
    // A box read before the stylesheet arrives is the unstyled layout.
    await expect(about).toHaveCSS("min-height", "44px");
    await expect(page.locator("#theme-toggle")).toBeHidden();
    const before = (await about.boundingBox())!.x;
    await expect(page.locator("#theme-toggle")).toBeVisible();
    expect((await about.boundingBox())!.x).toBe(before);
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
    for (const target of [page.getByRole("link", { name: "Source on GitHub" }), page.locator("#refresh")]) {
      expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
  });
});

test("the corner folds once per saved link and respects reduced motion", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  // Observe at swap time so a slow assertion cannot miss a short animation.
  const folds = await page.locator(".mark").evaluateHandle((el) => {
    const seen = new Set<Animation>();
    document.addEventListener("htmx:afterSwap", () => {
      for (const animation of el.getAnimations({ subtree: true })) {
        if (!(animation instanceof CSSAnimation)) seen.add(animation);
      }
    });
    return seen;
  });
  const count = () => folds.evaluate((seen) => seen.size);
  const settled = () => folds.evaluate((seen) => Promise.all([...seen].map((a) => a.finished.then(() => true))));
  await field(page).fill(uniqueUrl(info));
  await aliasField(page).fill("links");
  await shorten(page).click();
  await expect(formError(page)).toContainText("reserved");
  expect(await count()).toBe(0);
  await page.locator("#alias").fill("");
  await create(page, uniqueUrl(info));
  await expect.poll(count).toBe(3);
  await settled();
  await create(page, uniqueUrl(info));
  await expect.poll(count).toBe(6);
  await settled();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await create(page, uniqueUrl(info));
  expect(await count()).toBe(6);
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

test("focus is on Copy on the first frame that shows the new row", async ({ page }, info) => {
  await page.goto("/");
  await field(page).fill(uniqueUrl(info));
  const seen = await focusOnFirstFrame(page, ".link[data-state] .badge");
  await field(page).press("Enter");
  await expect(page.locator(".link[data-state]")).toHaveCount(1);
  expect(await seen()).toMatch(/^Copy/);
});
