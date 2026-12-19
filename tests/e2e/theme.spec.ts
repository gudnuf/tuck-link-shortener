// Theme toggle (contract.html "theme"): the cookie carries an explicit choice,
// the server sets the <html> class from it, and the toggle's label never
// changes; aria-pressed alone says whether dark is on.
import { expect, seed, test, uniqueUrl } from "./fixtures";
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

// The scrim behind the QR code is plain black in dark, by system or by
// choice: a navy one turns the green-black paper purple. getComputedStyle
// does not report ::backdrop in every engine, so this reads one pixel of the
// page, before and after the code opens full size.
const pixel = async (page: Page) => {
  const png = await page.screenshot({ clip: { x: 2, y: 2, width: 1, height: 1 } });
  // Decoded in a blank page: Tuck's CSP refuses data: images.
  const blank = await page.context().newPage();
  const rgb = await blank.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, `data:image/png;base64,${png.toString("base64")}`);
  await blank.close();
  return rgb;
};
const scrim = async (page: Page) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const paper = await pixel(page);
  await page.locator(".qr-link").click();
  await expect(page.locator("#qr-dialog")).toBeVisible();
  const behind = await pixel(page);
  await page.keyboard.press("Escape");
  return { paper, behind };
};
// A black scrim scales every channel of the paper by the same factor: it
// darkens without adding a hue. Each channel must drop to at most 60%, and
// the three factors may differ by at most 0.1 (8-bit rounding on a dark page).
const neutralDarkening = ({ paper, behind }: { paper: number[]; behind: number[] }) => {
  const factors = paper.map((c, i) => behind[i] / Math.max(c, 1));
  expect(Math.max(...factors), `${behind} darker than ${paper}`).toBeLessThanOrEqual(0.6);
  expect(Math.max(...factors) - Math.min(...factors), `${behind} keeps the hue of ${paper}`).toBeLessThanOrEqual(0.1);
};

test.describe("dark scrim", () => {
  // WebKit logs this CSP refusal for the styles it injects to take a
  // screenshot; the page itself adds none.
  test.use({ colorScheme: "dark", allowedConsoleErrors: /^Refused to apply a stylesheet\b/ });

  test("by system or by choice, the QR code's backdrop keeps the paper's green, not blue", async ({ page, context, baseURL }, info) => {
    await page.goto(`/links/${await seed(page, uniqueUrl(info))}`);
    neutralDarkening(await scrim(page));
    await context.addCookies([{ name: "theme", value: "dark", url: baseURL! }]);
    await page.emulateMedia({ colorScheme: "light" });
    await page.reload();
    await expect(html(page)).toHaveClass("theme-dark");
    neutralDarkening(await scrim(page));
  });
});
