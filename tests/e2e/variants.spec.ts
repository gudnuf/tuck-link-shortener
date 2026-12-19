// PLAN.md §8 E2E variants: JS disabled, reduced motion.
import { create, expect, field, formError, seed, shorten, test, uniqueUrl } from "./fixtures";

test.describe("JS disabled", () => {
  test.use({ javaScriptEnabled: false });

  test("POST redirects to the ticket with the badge and its heading focused; Links lands on /", async ({ page }, info) => {
    const destination = uniqueUrl(info);
    // The form posts under the page's own Referrer-Policy: no-referrer would
    // send Origin: null here, which Tuck refuses with 403.
    await page.goto("/");
    const posted = page.waitForResponse((r) => r.url().endsWith("/links") && r.request().method() === "POST");
    await field(page).fill(destination);
    await shorten(page).click();
    expect((await posted).status()).toBe(303);
    await expect(page).toHaveURL(/\/links\/[a-km-np-z2-9]{6}\?created=1$/);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading.locator(".badge")).toHaveText("Created");
    await expect(heading).toBeFocused();
    await expect(page.locator(".ticket-dest dd")).toHaveText(destination);
    await expect(page.locator(".ticket [data-count]")).toHaveText("0");
    // Copy and Share need JS; Open, the QR code and Save image do not.
    await expect(page.locator(".ticket .copy")).toBeHidden();
    await expect(page.locator(".ticket .share")).toBeHidden();
    await expect(page.locator("#qr-code")).toBeVisible();
    await expect(page.getByRole("link", { name: "Save image" })).toBeVisible();
    await expect(page.locator(".ticket-open")).toBeVisible();
    await page.getByRole("link", { name: "Links" }).click();
    await expect(page).toHaveURL(/:\d+\/$/);
    // All links is a plain link too, to the page of every link.
    await page.getByRole("link", { name: "All links" }).click();
    await expect(page).toHaveURL(/:\d+\/links$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("All links");
    await expect(page.locator("#links tbody").getByRole("row").filter({ hasText: destination })).toHaveCount(1);
  });

  // A control either works without JS or is not shown: no half-drawn split
  // button, no control that only asks for JavaScript.
  test("every control shown works without JS, and Save image is one whole pill", async ({ page }, info) => {
    const code = await seed(page, uniqueUrl(info));
    const shown = () => page.locator("button, [role=button]").evaluateAll((els) => els
      .filter((el) => el.checkVisibility({ visibilityProperty: true }))
      .map((el) => el.getAttribute("aria-label") ?? el.textContent!.trim()));
    for (const [path, buttons] of [["/", ["Shorten", "About"]], ["/links", ["About"]], [`/links/${code}`, ["About"]]] as const) {
      await page.goto(path);
      expect(await shown(), path).toEqual(buttons);
      await expect(page.locator("body"), path).not.toContainText("JavaScript");
    }
    // On the ticket: Save image is a download link drawn as one full pill.
    const save = page.getByRole("link", { name: "Save image" });
    await expect(save).toBeVisible();
    const corners = await save.evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius];
    });
    expect(new Set(corners).size, corners.join(" ")).toBe(1);
    expect(parseFloat(corners[0])).toBeGreaterThan(0);
    // Nothing covers or clips it: its four corners hit the link itself.
    const box = (await save.boundingBox())!;
    for (const [x, y] of [[box.x + box.width / 2, box.y + 2], [box.x + 2, box.y + box.height / 2], [box.x + box.width - 2, box.y + box.height / 2]])
      expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest("#save-image") != null, [x, y])).toBe(true);
  });

  test("an error re-renders the form and focuses the field; loading /links then shows every link", async ({ page }) => {
    await page.goto("/");
    await field(page).fill("ftp://example.com");
    await shorten(page).click();
    await expect(page).toHaveURL(/\/links$/);
    await expect(formError(page)).toContainText("Use an http or https link");
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("ftp://example.com");
    await page.goto(page.url());
    await expect(page).toHaveURL(/\/links$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("All links");
    await expect(field(page)).toHaveCount(0);
  });
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("no animations run and the result is the same", async ({ page }, info) => {
    await page.goto("/");
    await create(page, uniqueUrl(info));
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });
});
