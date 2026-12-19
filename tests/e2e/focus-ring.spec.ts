// A pointer click or a page hand-off never draws a focus ring; a keyboard
// user still sees one on the same controls.
import type { Locator, Page } from "@playwright/test";
import { create, expect, field, rowFor, seed, shorten, tabKey, test, uniqueUrl } from "./fixtures";

// The outline the control draws right now, and whether it is the focused one.
// A row's link draws its ring on ::after, which covers the row.
const ring = (target: Locator, pseudo: "::after" | null = null) =>
  target.evaluate((el, pseudo) =>
    `${el === document.activeElement ? "focused" : "unfocused"} ${getComputedStyle(el, pseudo).outlineStyle}`, pseudo);
// Save image and the QR code are links; the others are buttons.
const control = (page: Page, name: string) =>
  page.getByRole(/^(Save image|Show the QR)/.test(name) ? "link" : "button", { name, exact: name === "Save image" || !name.startsWith("Show") });
const twoFrames = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

test.beforeEach(async ({ page }) => {
  // Zero-length transitions, so the outline reads final at once.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    Object.defineProperty(navigator, "share", { configurable: true, value: async () => {} });
  });
});

test("a mouse submit lands on the ticket with its heading focused and no ring", async ({ page }, info) => {
  await page.goto("/");
  await create(page, uniqueUrl(info));
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toBeFocused();
  await twoFrames(page);
  expect(await ring(heading)).toBe("focused none");
});

test("clicking the ticket's buttons and a row's Copy shows no ring", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  const code = await seed(page, destination);
  await page.goto(`/links/${code}`);
  for (const name of ["Copy link", "Share", "Save image"]) {
    const button = control(page, name);
    await button.click();
    await twoFrames(page);
    expect(await ring(button), name).toMatch(/ none$/);
  }
  await page.goto("/links");
  const copy = rowFor(page, destination).getByRole("button", { name: /^Copy / });
  await copy.click();
  await twoFrames(page);
  expect(await ring(copy)).toMatch(/ none$/);
});

test("keyboard focus rings a row, its Copy and the ticket's controls", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  const code = await seed(page, destination);
  await page.goto("/links");
  const row = rowFor(page, destination);
  await page.keyboard.press(tabKey(page));
  await row.locator("a.short").focus();
  expect(await ring(row.locator("a.short"), "::after")).toBe("focused solid");
  await page.keyboard.press(tabKey(page));
  const copy = row.getByRole("button", { name: /^Copy / });
  await expect(copy).toBeFocused();
  expect(await ring(copy)).toBe("focused solid");

  await page.goto(`/links/${code}`);
  await page.locator(".ticket-open").focus();
  for (const name of ["Copy link", "Share", "Show the QR code", "Save image"]) {
    await page.keyboard.press(tabKey(page));
    const button = control(page, name);
    await expect(button).toBeFocused();
    expect(await ring(button), name).toBe("focused solid");
  }
});

test("a keyboard submit focuses the ticket heading without a ring; Tab rings Open", async ({ page }, info) => {
  await page.goto("/");
  await field(page).fill(uniqueUrl(info));
  await shorten(page).focus();
  await page.keyboard.press("Enter");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toBeFocused();
  await twoFrames(page);
  expect(await ring(heading)).toBe("focused none");
  await page.keyboard.press(tabKey(page));
  const open = page.locator(".ticket-open");
  await expect(open).toBeFocused();
  expect(await ring(open)).toBe("focused solid");
});
