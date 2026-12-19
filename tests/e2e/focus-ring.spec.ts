// A pointer click or a script hand-off never draws a focus ring; a keyboard
// user still sees one on the same controls.
import type { Locator, Page } from "@playwright/test";
import { create, expect, field, shorten, tabKey, test, uniqueUrl } from "./fixtures";

// The outline the control draws right now, and whether it is the focused one.
const ring = (target: Locator) =>
  target.evaluate((el) => `${el === document.activeElement ? "focused" : "unfocused"} ${getComputedStyle(el).outlineStyle}`);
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

test("a mouse submit hands focus to the new row's Copy without a ring", async ({ page }, info) => {
  await page.goto("/");
  const row = await create(page, uniqueUrl(info));
  await expect(row).toHaveAttribute("data-state", "just-created");
  const copy = row.getByRole("button", { name: /^Copy / });
  await expect(copy).toBeFocused();
  await twoFrames(page);
  expect(await ring(copy)).toBe("focused none");
  await copy.click();
  await twoFrames(page);
  expect(await ring(copy)).toMatch(/ none$/);
});

test("clicking Copy, Share and QR code shows no ring", async ({ page }, info) => {
  await page.goto("/");
  const destination = uniqueUrl(info);
  await create(page, destination);
  // A fresh load: the row is no longer just created.
  await page.goto("/");
  const row = page.locator("#links").getByRole("row").filter({ hasText: destination });
  await expect(row).not.toHaveAttribute("data-state", /.*/);
  for (const name of [/^Copy /, /^Share /, /^QR code for/]) {
    const button = row.getByRole("button", { name });
    await button.click();
    await twoFrames(page);
    if (/QR/.test(String(name))) {
      const dialog = page.getByRole("dialog", { name: "QR code" });
      await expect(dialog).toBeVisible();
      expect(await ring(dialog.getByRole("button", { name: "Close" }))).toMatch(/ none$/);
      await dialog.getByRole("button", { name: "Close" }).click();
      await expect(dialog).toBeHidden();
      await twoFrames(page);
    }
    expect(await ring(button), String(name)).toMatch(/ none$/);
  }
});

test("keyboard focus on Copy, Share and QR code shows the ring, and Escape returns it", async ({ page }, info) => {
  await page.goto("/");
  const destination = uniqueUrl(info);
  await create(page, destination);
  await page.goto("/");
  const row = page.locator("#links").getByRole("row").filter({ hasText: destination });
  await row.locator("a.short").focus();
  for (const name of [/^Copy /, /^Share /, /^QR code for/]) {
    await page.keyboard.press(tabKey(page));
    const button = row.getByRole("button", { name });
    await expect(button).toBeFocused();
    expect(await ring(button), String(name)).toBe("focused solid");
  }
  const open = row.getByRole("button", { name: /^QR code for/ });
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "QR code" });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  expect(await ring(open)).toBe("focused solid");
});

test("a keyboard submit still rings the new row's Copy", async ({ page }, info) => {
  await page.goto("/");
  await field(page).fill(uniqueUrl(info));
  await page.keyboard.press(tabKey(page));
  await expect(shorten(page)).toBeFocused();
  await page.keyboard.press("Enter");
  const copy = page.locator('.link[data-state="just-created"]').getByRole("button", { name: /^Copy / });
  await expect(copy).toBeFocused();
  await twoFrames(page);
  expect(await ring(copy)).toBe("focused solid");
});
