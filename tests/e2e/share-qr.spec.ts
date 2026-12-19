// The per-row Share and QR code controls. Both need JS; Share also needs the
// Web Share API, which these tests stub or remove.
import type { Locator, Page } from "@playwright/test";
import jsQR from "jsqr";
import { create, expect, test, uniqueUrl } from "./fixtures";

type ShareMode = "ok" | "AbortError" | "NotAllowedError";
// navigator.share records its argument, then resolves or rejects by mode.
const stubShare = (page: Page, mode: ShareMode) =>
  page.addInitScript((mode) => {
    const calls: unknown[] = [];
    Object.assign(window, { shareCalls: calls });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: (d?: ShareData) => !!d?.url });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (d: ShareData) => {
        calls.push(d);
        if (mode !== "ok") throw new DOMException("stub", mode);
      },
    });
  }, mode);
const shareCalls = (page: Page) => page.evaluate(() => (window as unknown as { shareCalls: unknown[] }).shareCalls);
const twoFrames = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

async function createdRow(page: Page, info: Parameters<typeof uniqueUrl>[0]) {
  await page.goto("/");
  const row = await create(page, uniqueUrl(info));
  const shown = (await row.locator("a.short bdi").textContent())!;
  return { row, short: `${new URL(page.url()).protocol}//${shown}` };
}

test.describe("Share", () => {
  test("is a named icon that hands the short URL to the share sheet", async ({ page }, info) => {
    await stubShare(page, "ok");
    const { row, short } = await createdRow(page, info);
    const share = row.getByRole("button", { name: `Share ${short}`, exact: true });
    await expect(share).toHaveAttribute("title", "Share");
    await expect(share).toHaveText("");
    await expect(share.locator("svg")).toBeVisible();
    await share.click();
    expect(await shareCalls(page)).toEqual([{ title: "Tuck link", url: short }]);
    await twoFrames(page);
    await expect(page.locator("#announce")).not.toHaveAttribute("data-state", /.*/);
  });

  test("is not shown when the browser has no share sheet", async ({ page }, info) => {
    await page.addInitScript(() => {
      for (const name of ["share", "canShare"]) Object.defineProperty(navigator, name, { configurable: true, value: undefined });
    });
    const { row } = await createdRow(page, info);
    await expect(row.locator("[data-share]")).toBeHidden();
    await expect(row.getByRole("button", { name: /^Share/ })).toHaveCount(0);
    await expect(row.getByRole("button", { name: /^QR code for/ })).toBeVisible();
  });

  test("is not shown when canShare refuses the data", async ({ page }, info) => {
    await stubShare(page, "ok");
    await page.addInitScript(() => Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false }));
    const { row } = await createdRow(page, info);
    await expect(row.locator("[data-share]")).toBeHidden();
  });

  test("a cancelled share says nothing", async ({ page }, info) => {
    await stubShare(page, "AbortError");
    const { row } = await createdRow(page, info);
    await expect(page.locator("#announce")).toHaveText("Short link created");
    await row.getByRole("button", { name: /^Share/ }).click();
    expect(await shareCalls(page)).toHaveLength(1);
    await twoFrames(page);
    await expect(page.locator("#announce")).toHaveText("Short link created");
    await expect(page.locator("#announce")).not.toHaveAttribute("data-state", /.*/);
  });

  test("a share that fails shows the toast", async ({ page }, info) => {
    await stubShare(page, "NotAllowedError");
    const { row } = await createdRow(page, info);
    await row.getByRole("button", { name: /^Share/ }).click();
    const toast = page.locator("#announce");
    await expect(toast).toHaveText("Could not share. Copy the link instead.");
    await expect(toast).toHaveAttribute("data-state", "error");
    await expect(toast).toBeVisible();
  });
});

// The picture a phone camera gets: a screenshot of the drawn code, read back
// by a decoder that shares nothing with the encoder.
async function decode(page: Page, code: Locator): Promise<string | undefined> {
  const png = await code.screenshot({ scale: "css" });
  const blank = await page.context().newPage();
  const { width, height, data } = await blank.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    return { width: img.width, height: img.height, data: [...ctx.getImageData(0, 0, img.width, img.height).data] };
  }, `data:image/png;base64,${png.toString("base64")}`);
  await blank.close();
  return jsQR(Uint8ClampedArray.from(data), width, height)?.data;
}

test.describe("QR code", () => {
  // In WebKit an element screenshot injects a <style> that the CSP refuses.
  test.use({ allowedConsoleErrors: /^Refused to apply a stylesheet\b/ });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme}: the dialog shows a code that scans to the short URL`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme });
      const { row, short } = await createdRow(page, info);
      const open = row.getByRole("button", { name: `QR code for ${short}`, exact: true });
      await expect(open).toHaveAttribute("title", "QR code");
      await expect(open).toHaveText("");
      const dialog = page.getByRole("dialog", { name: "QR code" });
      await expect(dialog).toBeHidden();
      await open.click();
      await expect(dialog).toBeVisible();
      await expect(dialog).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByText(short, { exact: true })).toBeVisible();
      const code = dialog.getByRole("img", { name: `QR code for ${short}`, exact: true });
      await expect(code).toBeVisible();
      expect(await decode(page, code)).toBe(short);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }

  test("Escape and Close both close it and return focus to the button", async ({ page }, info) => {
    const { row } = await createdRow(page, info);
    const open = row.getByRole("button", { name: /^QR code for/ });
    const dialog = page.getByRole("dialog", { name: "QR code" });
    await open.focus();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  });

  test("a second row's code replaces the first", async ({ page }, info) => {
    const first = await createdRow(page, info);
    const second = await create(page, uniqueUrl(info));
    const dialog = page.getByRole("dialog", { name: "QR code" });
    await first.row.getByRole("button", { name: /^QR code for/ }).click();
    await expect(dialog.getByText(first.short, { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await second.getByRole("button", { name: /^QR code for/ }).click();
    await expect(dialog.getByText(first.short, { exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("img")).toHaveCount(1);
    const secondShort = `${new URL(page.url()).protocol}//${(await second.locator("a.short bdi").textContent())!}`;
    expect(await decode(page, dialog.getByRole("img", { name: `QR code for ${secondShort}`, exact: true }))).toBe(secondShort);
  });
});

test("the row's actions are 44px targets side by side, with no overflow", async ({ page }, info) => {
  await stubShare(page, "ok");
  const { row } = await createdRow(page, info);
  const boxes = [];
  for (const name of [/^Copy/, /^Share/, /^QR code for/]) boxes.push((await row.getByRole("button", { name }).boundingBox())!);
  for (const [i, box] of boxes.entries()) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    if (i) {
      expect(box.x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width);
      expect(box.y).toBe(boxes[0].y);
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test.describe("JS disabled", () => {
  test.use({ javaScriptEnabled: false });

  test("Share and QR code are not shown", async ({ page }, info) => {
    const destination = uniqueUrl(info);
    const seeded = await page.request.post("/links", { form: { url: destination }, maxRedirects: 0 });
    expect(seeded.status()).toBe(303);
    await page.goto("/");
    const row = page.locator("#links").getByRole("row").filter({ hasText: destination });
    await expect(row.locator("a.short")).toBeVisible();
    await expect(row.locator("[data-share]")).toBeHidden();
    await expect(row.locator("[data-qr]")).toBeHidden();
    await expect(page.locator("#qr")).toBeHidden();
  });
});

test("the click count is an icon and a number that reads as Clicks", async ({ page }, info) => {
  const { row } = await createdRow(page, info);
  const cell = row.getByRole("cell", { name: "Clicks 0", exact: true });
  await expect(cell).toHaveAttribute("title", "Clicks");
  await expect(cell.locator("svg")).toBeVisible();
  // The word is for screen readers and the tooltip only.
  expect((await cell.getByText("Clicks").boundingBox())!.width).toBeLessThanOrEqual(1);
  expect(await cell.evaluate((el) => getComputedStyle(el, "::before").content)).toBe("none");
  await expect(cell.locator("[data-count]")).toBeVisible();
});

test("a phone row is two lines: link and count, then destination and actions", async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const { row } = await createdRow(page, info);
  const mid = async (target: Locator) => {
    const box = (await target.boundingBox())!;
    return box.y + box.height / 2;
  };
  const [link, count, dest, copy] = [row.locator("a.short"), row.locator("[data-count]"), row.locator(".link-url"), row.locator(".copy")];
  expect(Math.abs((await mid(count)) - (await mid(link.locator("bdi"))))).toBeLessThanOrEqual(4);
  expect(Math.abs((await mid(dest)) - (await mid(copy)))).toBeLessThanOrEqual(4);
  expect((await row.boundingBox())!.height).toBeLessThanOrEqual(100);
  // The count never covers the link.
  const [l, c] = [(await link.boundingBox())!, (await count.boundingBox())!];
  expect(c.x).toBeGreaterThanOrEqual(l.x + l.width);
});
