// The "Your link" preview line (the alias input in place), the icon controls,
// the short link as the link, the 404 mark, and what an error does to the
// highlight and the focus ring.
import type { Locator, Page } from "@playwright/test";
import { aliasField, create, createRow, expect, field, formError, seed, settled, shorten, test, ticketShort, uniqueUrl } from "./fixtures";

// Measured in the document, so a scroll between two readings does not count.
const linksTop = (page: Page) =>
  page.locator("#links").evaluate((el) => el.getBoundingClientRect().y + scrollY);
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
// What hides part of the form error, empty when it shows whole: an ancestor
// up to the form that clips its box, or anything drawn over its last line.
const clipped = (page: Page) =>
  formError(page).evaluate((el) => {
    el.scrollIntoView({ block: "center" });
    const problems: string[] = [];
    const box = el.getBoundingClientRect();
    for (let a = el.parentElement; a; a = a.parentElement) {
      const s = getComputedStyle(a);
      const r = a.getBoundingClientRect();
      if ((s.overflowX !== "visible" || s.overflowY !== "visible") &&
        (box.top < r.top - 0.5 || box.bottom > r.bottom + 0.5 || box.left < r.left - 0.5 || box.right > r.right + 0.5))
        problems.push(`clipped by ${a.tagName.toLowerCase()}.${a.className}`);
      if (a.id === "create-form") break;
    }
    const range = document.createRange();
    range.selectNodeContents(el.lastChild!);
    const lines = range.getClientRects();
    const last = lines[lines.length - 1];
    const hit = document.elementFromPoint(last.x + last.width / 2, last.y + last.height / 2);
    if (!hit || !el.contains(hit)) problems.push(`last line under ${hit?.tagName.toLowerCase() ?? "nothing"}`);
    return problems;
  });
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
    await page.goto("/");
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

  // The error's slot is the space between the form and the list, so a
  // message never moves the list. Every message fits it: two lines at 360px,
  // one where the form is wide. Linux system fonts set the bold message wider
  // than macOS's; CI runs these on Linux.
  test("an alias or URL error shows whole in its slot and never moves the list", async ({ page }, info) => {
    const taken = uniqueAlias(info);
    await page.goto("/");
    await create(page, uniqueUrl(info), taken);
    await page.goto("/");
    await settled(page);
    const before = await linksTop(page);
    const cases: [string, string, string | RegExp][] = [
      [uniqueUrl(info), taken, "That alias is taken. Try another."],
      [uniqueUrl(info), "links", "That alias is reserved. Try another."],
      [uniqueUrl(info), "a_b", "That alias has “_”. Use 3–32 letters, digits or hyphens."],
      // The longest messages Tuck sends.
      [uniqueUrl(info), "my launch!", "That alias has a space and “!”. Use 3–32 letters, digits or hyphens."],
      [uniqueUrl(info), "a_b.c!d", "That alias has “_” and more. Use 3–32 letters, digits or hyphens."],
      [`https://${"a".repeat(64)}.example/`, "", "Use a domain name of up to 253 characters, 63 between dots."],
      ["not a url", "", /\S/],
    ];
    for (const [url, alias, message] of cases) {
      const label = `"${alias || url.slice(0, 20)}"`;
      await field(page).fill(url);
      await aliasField(page).fill(alias);
      await shorten(page).click();
      await expect(formError(page)).toHaveText(message);
      await expect(formError(page)).toBeVisible();
      expect(await linksTop(page), `the list stays put after ${label}`).toBe(before);
      const error = (await formError(page).boundingBox())!;
      const form = (await page.locator("#create-form").boundingBox())!;
      expect(error.x + error.width, `${label} fits the form`).toBeLessThanOrEqual(form.x + form.width + 0.5);
      const list = (await page.locator("#links").boundingBox())!;
      expect(list.y, `the list starts below ${label}`).toBeGreaterThanOrEqual(error.y + error.height);
      expect(await fits(page)).toBe(true);
    }
    // The message sits right under the form's last line: the fields where the
    // form is one line, Shorten on a phone.
    const controls = await Promise.all(["#alias", "#create-form .button-primary"].map(
      async (sel) => (await page.locator(sel).boundingBox())!));
    const bottom = Math.max(...controls.map((b) => b.y + b.height));
    const error = (await formError(page).boundingBox())!;
    expect(error.y).toBeGreaterThanOrEqual(bottom - 1);
    expect(error.y - bottom).toBeLessThanOrEqual(24);
  });

  // The slot holds every message at the default text size. With a user's
  // letter spacing of 0.12em (WCAG 1.4.12 text spacing) or a larger default
  // font size the longest messages may need more than the slot, so the list
  // may move, but each message still shows whole, clipped by nothing and
  // overlapping neither the heading nor the list.
  const adjustments: Record<string, (page: Page) => Promise<unknown>> = {
    "0.12em letter spacing": (page) => formError(page).evaluate((el) => (el.style.letterSpacing = "0.12em")),
    // Verdana on macOS and DejaVu Sans on Linux are wider than either
    // system UI font; Linux CI overflowed where macOS fit.
    "a 150% default font size and a wide font": (page) => page.evaluate(() => {
      document.documentElement.style.fontSize = "150%";
      document.documentElement.style.setProperty("--font-ui", "Verdana, \"DejaVu Sans\", sans-serif");
    }),
  };
  for (const [name, adjust] of Object.entries(adjustments)) {
    test(`with ${name} an error shows whole, unclipped, above the list`, async ({ page }, info) => {
      // A row, so the list head shows All links beside Refresh.
      await seed(page, uniqueUrl(info));
      await page.goto("/");
      const cases: [string, string, string][] = [
        [uniqueUrl(info), "my launch!", "That alias has a space and “!”. Use 3–32 letters, digits or hyphens."],
        [uniqueUrl(info), "a_b.c!d", "That alias has “_” and more. Use 3–32 letters, digits or hyphens."],
        [`https://${"a".repeat(64)}.example/`, "", "Use a domain name of up to 253 characters, 63 between dots."],
      ];
      for (const [url, alias, message] of cases) {
        await field(page).fill(url);
        await aliasField(page).fill(alias);
        await shorten(page).click();
        await expect(formError(page)).toHaveText(message);
        await adjust(page);
        expect(await clipped(page), `${message} is not clipped`).toEqual([]);
        const error = (await formError(page).boundingBox())!;
        const form = (await page.locator("#create-form").boundingBox())!;
        expect(error.x + error.width, `${message} fits the form`).toBeLessThanOrEqual(form.x + form.width + 0.5);
        const heading = (await page.locator("#links-title").boundingBox())!;
        const list = (await page.locator("#links").boundingBox())!;
        expect(list.y, `the list starts below ${message}`).toBeGreaterThanOrEqual(error.y + error.height);
        expect(heading.y).toBeGreaterThanOrEqual(error.y + error.height);
        expect(await fits(page)).toBe(true);
        // The list head keeps its controls inside the column and Refresh
        // keeps its 44px target.
        expect(await page.locator(".links-head").evaluate((el) => {
          const edge = el.getBoundingClientRect().right;
          return [...el.children].filter((c) => c.getBoundingClientRect().right > edge + 0.5).map((c) => c.className);
        })).toEqual([]);
        expect((await page.locator("#refresh").boundingBox())!.width).toBeGreaterThanOrEqual(44);
      }
    });
  }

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
      await page.goto("/");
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
      let reached = false;
      const held = new Promise<void>((r) => (release = r));
      // The home page updates from its own list, GET /.
      await page.route((url) => url.pathname === "/", async (route) => {
        reached = true;
        await held;
        await route.continue();
      });
      const refresh = page.locator("#refresh");
      await refresh.click();
      await expect.poll(() => reached, { message: "the update waits at the gate" }).toBe(true);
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
    await page.getByRole("button", { name: "Shorten" }).focus();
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
