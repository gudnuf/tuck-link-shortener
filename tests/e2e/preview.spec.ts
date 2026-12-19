// The "Your link" preview line (the alias input in place), the icon controls,
// the short link as the link, the 404 mark, and what an error does to the
// highlight and the focus ring.
import type { Locator, Page } from "@playwright/test";
import { aliasField, create, createRow, expect, field, formError, settled, shorten, test, ticketShort, uniqueUrl } from "./fixtures";

const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const uniqueAlias = (info: { workerIndex: number; project: { name: string } }) =>
  `p${Date.now().toString(36)}${info.workerIndex}${info.project.name.length}`;
// Computed colours as the browser serializes them, to compare without parsing.
const style = (target: Locator, prop: "outlineColor" | "outlineStyle" | "boxShadow" | "color") =>
  target.evaluate((el, p) => getComputedStyle(el)[p], prop);

test.describe("alias field", () => {
  test("is on the page from the start, named by its label and the host it extends", async ({ page, baseURL }) => {
    await page.goto("/");
    const host = new URL(baseURL!).host;
    const alias = page.locator("#alias");
    await expect(alias).toBeVisible();
    await expect(alias).toBeInViewport({ ratio: 1 });
    await expect(alias).toHaveAccessibleName(`Alias, optional ${host}/`);
    await expect(alias).not.toHaveAttribute("aria-describedby", /.*/);
    await expect(alias).toHaveAttribute("placeholder", "random");
    const prefix = (await page.locator(".field-prefix").boundingBox())!;
    const input = (await alias.boundingBox())!;
    expect(input.x - (prefix.x + prefix.width)).toBeLessThanOrEqual(8);
    expect(Math.abs(input.y + input.height / 2 - (prefix.y + prefix.height / 2))).toBeLessThan(4);
    expect((await page.locator("label", { has: alias }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test("typing an alias makes that link; leaving it empty makes a random code", async ({ page }, info) => {
    await page.goto("/");
    const alias = uniqueAlias(info);
    const origin = new URL(page.url()).origin;
    await create(page, uniqueUrl(info), alias.toUpperCase());
    expect(await ticketShort(page)).toBe(`${origin}/${alias}`);
    await page.getByRole("link", { name: "Shorten another" }).click();
    await expect(aliasField(page)).toHaveValue("");
    await create(page, uniqueUrl(info));
    expect(await ticketShort(page)).toMatch(new RegExp(`^${origin}/[a-km-np-z2-9]{6}$`));
  });

  test("the longest alias and a long URL cause no horizontal overflow", async ({ page }) => {
    await page.goto("/");
    await field(page).fill(`https://example.com/${"a".repeat(2000)}`);
    await aliasField(page).fill("w".repeat(32));
    expect(await fits(page)).toBe(true);
    const line = (await page.locator("label", { has: page.locator("#alias") }).boundingBox())!;
    const form = (await page.locator("#create-form").boundingBox())!;
    expect(line.x + line.width).toBeLessThanOrEqual(form.x + form.width + 0.5);
    await expect(page.locator("#alias")).toBeInViewport({ ratio: 1 });
  });

  // As in the approved design, a message takes its own lines and pushes the
  // list down. Linux system fonts set the bold message wider than macOS's;
  // letter spacing on the message stands in for the wider font.
  for (const spacing of ["normal", "0.12em"]) test(`an alias or URL error shows whole, above the list, with no overflow (letter spacing ${spacing})`, async ({ page }, info) => {
    await page.goto("/");
    const taken = uniqueAlias(info);
    await createRow(page, uniqueUrl(info), taken);
    await settled(page);
    const cases: [string, string, string | RegExp][] = [
      [uniqueUrl(info), taken, "That alias is taken. Try another."],
      [uniqueUrl(info), "links", "That alias is reserved. Try another."],
      [uniqueUrl(info), "a_b", "That alias has a “_”. Use 3 to 32 letters, digits or hyphens."],
      ["not a url", "", /\S/],
    ];
    for (const [url, alias, message] of cases) {
      await field(page).fill(url);
      await aliasField(page).fill(alias);
      await shorten(page).click();
      await expect(formError(page)).toHaveText(message);
      await expect(formError(page)).toBeVisible();
      await formError(page).evaluate((el, spacing) => (el.style.letterSpacing = spacing), spacing);
      const error = (await formError(page).boundingBox())!;
      const form = (await page.locator("#create-form").boundingBox())!;
      expect(error.x + error.width, `"${alias || url}" fits the form`).toBeLessThanOrEqual(form.x + form.width + 0.5);
      const list = (await page.locator("#links").boundingBox())!;
      expect(list.y, `the list starts below "${alias || url}"`).toBeGreaterThanOrEqual(error.y + error.height);
      expect(await fits(page)).toBe(true);
    }
    // The message sits right under the line it is about.
    await field(page).fill(uniqueUrl(info));
    await aliasField(page).fill("links");
    await shorten(page).click();
    await expect(formError(page)).toHaveText("That alias is reserved. Try another.");
    const slug = (await page.locator("#alias").boundingBox())!;
    const error = (await formError(page).boundingBox())!;
    expect(error.y).toBeGreaterThanOrEqual(slug.y + slug.height - 1);
    expect(error.y - (slug.y + slug.height)).toBeLessThanOrEqual(24);
  });

  test.describe("JS disabled", () => {
    test.use({ javaScriptEnabled: false });

    test("the alias is a labelled input in the form: a create with an alias works", async ({ page }, info) => {
      await page.goto("/");
      const alias = uniqueAlias(info);
      const destination = uniqueUrl(info);
      await field(page).fill(destination);
      await aliasField(page).fill(alias);
      await shorten(page).click();
      await expect(page).toHaveURL(new RegExp(`/links/${alias}\\?created=1$`));
      await expect(page.locator(".ticket-dest dd")).toHaveText(destination);
      await page.getByRole("link", { name: "Shorten another" }).click();
      // A taken alias comes back in the same line, focused, with its message.
      await field(page).fill(uniqueUrl(info));
      await aliasField(page).fill(alias);
      await shorten(page).click();
      await expect(formError(page)).toHaveText("That alias is taken. Try another.");
      await expect(aliasField(page)).toHaveValue(alias);
      await expect(aliasField(page)).toBeFocused();
    });
  });
});

test.describe("Refresh icon", () => {
  test("is a named link to / with a tooltip, a 44px target and a focus ring", async ({ page }) => {
    await page.goto("/");
    const refresh = page.getByRole("link", { name: "Refresh", exact: true });
    await expect(refresh).toHaveAttribute("id", "refresh");
    await expect(refresh).toHaveAttribute("href", "/");
    await expect(refresh).toHaveAttribute("title", "Refresh");
    await expect(refresh).toHaveText("");
    await expect(refresh.locator("svg")).toBeVisible();
    const box = (await refresh.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBe(box.height);
    // Focus that follows a key press shows the ring; Tab order is checked in
    // main-flow.spec.ts (WebKit skips links on Tab by default).
    await page.keyboard.press("Tab");
    await refresh.focus();
    await expect(refresh).toBeFocused();
    expect(await style(refresh, "outlineStyle")).toBe("solid");
  });

  for (const motion of ["no-preference", "reduce"] as const) {
    test(`with ${motion} motion a press ${motion === "reduce" ? "does not turn" : "turns"} the arrow once`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: motion });
      await page.goto("/");
      await settled(page);
      let release = () => {};
      const held = new Promise<void>((r) => (release = r));
      await page.route("**/links", async (route) => {
        await held;
        await route.continue();
      });
      const refresh = page.locator("#refresh");
      await refresh.click();
      const spinning = () => refresh.locator("svg").evaluate((el) => el.getAnimations().length);
      expect(await spinning()).toBe(motion === "reduce" ? 0 : 1);
      release();
      // Other tests share this server, so the update may bring their rows.
      await expect(page.locator("#announce")).toHaveText(/^(List updated|\d+ new links?)$/);
      await expect.poll(spinning).toBe(0);
    });
  }
});

test.describe("404 mark", () => {
  // In WebKit an element screenshot injects a <style> that the CSP refuses.
  // Nothing else on these two pages may log, in any browser.
  test.use({ allowedConsoleErrors: /^Refused to apply a stylesheet\b/ });

  test("the 404 page's mark shows the same red corner as the home page's", async ({ page }) => {
    // Compare the two marks at rest. The entrance has its own motion test.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const loaded = async (path: string) => {
      await page.goto(path);
      const mark = page.locator(".mark");
      expect(await mark.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
      return mark;
    };
    const home = await (await loaded("/")).screenshot();
    const mark = await loaded("/no-such-link");
    const missing = await mark.screenshot();
    expect(missing.equals(home)).toBe(true);
    // The comparison means something only if the corner is in the picture:
    // without its red the pixels must change.
    await mark.evaluate((el) => (el as unknown as SVGElement).style.setProperty("--red", "transparent"));
    expect((await mark.screenshot()).equals(missing)).toBe(false);
  });
});

test("a focused field in error shows one ring, in the error colour", async ({ page }, info) => {
  await page.goto("/");
  const red = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--red)";
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  });
  const fields: [string, string, Locator, Locator][] = [
    ["not a url", "", page.locator("#url"), page.locator("label", { has: page.locator("#url") })],
    [uniqueUrl(info), "links", page.locator("#alias"), page.locator("label", { has: page.locator("#alias") })],
  ];
  for (const [url, alias, input, ringed] of fields) {
    await field(page).fill(url);
    await aliasField(page).fill(alias);
    await shorten(page).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    // Focused: the ring is the only red edge, so there is one indicator.
    expect(await style(ringed, "outlineStyle")).toBe("solid");
    expect(await style(ringed, "outlineColor")).toBe(red);
    expect(await style(ringed, "boxShadow")).not.toContain(red);
    expect(await style(input, "outlineStyle")).toBe("none");
    // Not focused: the error edge alone, no ring.
    await page.getByRole("button", { name: "About" }).focus();
    expect(await style(ringed, "outlineStyle")).toBe("none");
    await page.keyboard.press("Escape");
  }
});

test.describe("a row's controls", () => {
  test("Copy is an icon with a tooltip and a name; a press shows a check and says Copied", async ({ page, browserName }, info) => {
    await page.clock.install();
    await page.goto("/");
    const row = await createRow(page, uniqueUrl(info));
    const short = (await row.locator("[data-short-url]").textContent())!;
    const copy = row.getByRole("button", { name: `Copy ${short}`, exact: true });
    await expect(copy).toHaveAttribute("title", "Copy");
    await expect(copy).toHaveText("");
    const box = (await copy.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBe(box.width);
    const idle = await copy.innerHTML();
    await copy.click();
    await expect(copy).toHaveAttribute("data-state", "copied");
    await expect(page.locator("#announce")).toHaveText("Copied");
    await expect(copy).toHaveText("");
    expect(await copy.innerHTML()).not.toBe(idle);
    expect((await copy.boundingBox())!.width).toBe(box.width);
    if (browserName === "chromium") expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(short);
    await page.clock.runFor(1_700);
    await expect(copy).not.toHaveAttribute("data-state", /.*/);
    expect(await copy.innerHTML()).toBe(idle);
  });
});
