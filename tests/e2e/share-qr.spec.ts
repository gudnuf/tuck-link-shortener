// The ticket's sharing controls: Share, the server's QR code, Save image and
// its menu, and what works without JS. Rows carry Copy only.
import type { Locator, Page } from "@playwright/test";
import jsQR from "jsqr";
import { expect, rowFor, seed, test, uniqueUrl } from "./fixtures";

type ShareMode = "ok" | "AbortError" | "NotAllowedError";
// navigator.share records what it was handed; canShare accepts a URL, and
// files only when `files` is set.
const stubShare = (page: Page, mode: ShareMode, files = false) =>
  page.addInitScript(([mode, files]) => {
    const calls: unknown[] = [];
    Object.assign(window, { shareCalls: calls });
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: (d?: ShareData) => (d?.files ? files : !!d?.url),
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (d: ShareData) => {
        calls.push(d.files ? { files: d.files.map((f) => `${f.name} ${f.type} ${f.size > 0}`) } : d);
        if (mode !== "ok") throw new DOMException("stub", mode);
      },
    });
  }, [mode, files] as const);
const shareCalls = (page: Page) => page.evaluate(() => (window as unknown as { shareCalls: unknown[] }).shareCalls);
const twoFrames = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

// A saved link's ticket, opened from its address, and the short URL.
async function ticket(page: Page, info: Parameters<typeof uniqueUrl>[0]) {
  const destination = uniqueUrl(info);
  const code = await seed(page, destination);
  await page.goto(`/links/${code}`);
  return { code, destination, short: `${new URL(page.url()).origin}/${code}` };
}

// Decode a PNG with jsQR in a blank page.
async function decodePng(page: Page, png: Buffer): Promise<string | undefined> {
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
const decode = async (page: Page, code: Locator) => decodePng(page, await code.screenshot({ scale: "css" }));

test.describe("Share", () => {
  test("hands the short URL to the share sheet", async ({ page }, info) => {
    await stubShare(page, "ok");
    const { short } = await ticket(page, info);
    const share = page.getByRole("button", { name: "Share", exact: true });
    await expect(share).toBeVisible();
    await share.click();
    expect(await shareCalls(page)).toEqual([{ title: "Tuck link", url: short }]);
    await twoFrames(page);
    await expect(page.locator("#announce")).not.toHaveAttribute("data-state", /.*/);
  });

  test("is not shown when the browser has no share sheet or canShare refuses", async ({ page }, info) => {
    await page.addInitScript(() => {
      for (const name of ["share", "canShare"]) Object.defineProperty(navigator, name, { configurable: true, value: undefined });
    });
    await ticket(page, info);
    await expect(page.locator(".share")).toBeHidden();
    await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();

    const other = await page.context().newPage();
    await stubShare(other, "ok");
    await other.addInitScript(() => Object.defineProperty(navigator, "canShare", { configurable: true, value: () => false }));
    await other.goto(page.url());
    await expect(other.locator(".share")).toBeHidden();
    await other.close();
  });

  test("a cancelled share says nothing; a failed one shows the toast", async ({ page }, info) => {
    await stubShare(page, "AbortError");
    await ticket(page, info);
    const share = page.getByRole("button", { name: "Share", exact: true });
    await share.click();
    expect(await shareCalls(page)).toHaveLength(1);
    await twoFrames(page);
    await expect(page.locator("#announce")).toHaveText("");

    const failing = await page.context().newPage();
    await stubShare(failing, "NotAllowedError");
    await failing.goto(page.url());
    await failing.getByRole("button", { name: "Share", exact: true }).click();
    const toast = failing.locator("#announce");
    await expect(toast).toHaveText("Could not share. Copy the link instead.");
    await expect(toast).toHaveAttribute("data-state", "error");
    await failing.close();
  });
});

test.describe("QR code", () => {
  // WebKit logs this CSP refusal for the styles it injects to take an
  // element screenshot; the page itself adds none.
  test.use({ allowedConsoleErrors: /^Refused to apply a stylesheet\b/ });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme}: the ticket shows a code that scans to the short URL`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme });
      const { short } = await ticket(page, info);
      const code = page.getByRole("img", { name: `QR code for ${short}`, exact: true });
      await expect(code).toBeVisible();
      expect(await decode(page, code)).toBe(short);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }
});

test.describe("QR code full size", () => {
  test.use({ allowedConsoleErrors: /^Refused to apply a stylesheet\b/ });
  const dialog = (page: Page) => page.getByRole("dialog");
  const link = (page: Page, short: string) =>
    page.getByRole("link", { name: `Show the QR code for ${short} full size` });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme}: a click opens it in a modal that fits the screen and scans`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme });
      const { short } = await ticket(page, info);
      await link(page, short).click();
      await expect(dialog(page)).toBeVisible();
      await expect(dialog(page)).toHaveAccessibleName(`QR code for ${short}`);
      await expect(page).toHaveURL(/\/links\/[^/]+$/);
      const large = dialog(page).getByRole("img", { name: `QR code for ${short}`, exact: true });
      const box = (await large.boundingBox())!;
      const view = page.viewportSize()!;
      expect(box.width, "larger than the ticket's code").toBeGreaterThan(
        (await page.locator("#qr-code").boundingBox())!.width);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(view.width);
      const close = dialog(page).getByRole("button", { name: "Close" });
      const closeBox = (await close.boundingBox())!;
      expect(closeBox.y + closeBox.height, "Close shows without scrolling").toBeLessThanOrEqual(view.height);
      await expect(dialog(page)).toContainText(short.replace(/^https?:\/\//, ""));
      expect(await decode(page, large)).toBe(short);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }

  test("Close and Esc return focus to the code; a pointer click leaves no ring", async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { short } = await ticket(page, info);
    const opener = link(page, short);
    await opener.click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Close" }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(opener).toBeFocused();
    await twoFrames(page);
    expect(await opener.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("none");

    await opener.click();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test("Esc after a pointer open shows the ring; a pointer close after Enter does not", async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { short } = await ticket(page, info);
    const opener = link(page, short);
    const ring = async () => {
      await twoFrames(page);
      return opener.evaluate((el) => getComputedStyle(el).outlineStyle);
    };
    await opener.click();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await expect(opener).toBeFocused();
    expect(await ring()).toBe("solid");

    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "Close" }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(opener).toBeFocused();
    expect(await ring()).toBe("none");
  });

  test("a modified click opens the SVG in a new tab, not the modal", async ({ page, context }, info) => {
    const { code, short } = await ticket(page, info);
    const [tab] = await Promise.all([
      context.waitForEvent("page"),
      link(page, short).click({ modifiers: ["ControlOrMeta"] }),
    ]);
    await expect(tab).toHaveURL(new RegExp(`/links/${code}/qr\\.svg$`));
    await expect(dialog(page)).toBeHidden();
  });

  test.describe("on a short landscape screen", () => {
    test.use({ viewport: { width: 640, height: 280 } });

    test("a long caption scrolls inside the modal, which fits, and Close is reachable", async ({ page }, info) => {
      const { short } = await ticket(page, info);
      await link(page, short).click();
      await expect(dialog(page)).toBeVisible();
      // A deploy on a long host wraps the caption onto several lines.
      await dialog(page).locator(".qr-caption").evaluate((el) => {
        el.textContent = `${"a-long-host-label.".repeat(8)}example.com/code`;
      });
      const box = (await dialog(page).boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(280);
      const close = dialog(page).getByRole("button", { name: "Close" });
      await close.scrollIntoViewIfNeeded();
      await expect(close).toBeInViewport({ ratio: 0.9 });
      await close.click();
      await expect(dialog(page)).toBeHidden();
    });
  });

  test("the keyboard opens it with Enter, and a click outside closes it", async ({ page }, info) => {
    const { short } = await ticket(page, info);
    const opener = link(page, short);
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeVisible();
    await page.mouse.click(2, 2);
    await expect(dialog(page)).toBeHidden();
    await expect(opener).toBeFocused();
    // A click inside the modal, outside its controls, keeps it open.
    await opener.click();
    const box = (await dialog(page).boundingBox())!;
    await page.mouse.click(box.x + 4, box.y + 4);
    await expect(dialog(page)).toBeVisible();
  });

  test("the ticket has Links and no Shorten another", async ({ page }, info) => {
    await ticket(page, info);
    await expect(page.getByRole("link", { name: "Shorten another" })).toHaveCount(0);
    await expect(page.locator(".ticket-nav").getByRole("link")).toHaveText(["Links"]);
  });
});

// One pixel of the page, as [r, g, b].
async function rgbAt(page: Page, x: number, y: number) {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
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
}

test.describe("ticket shape", () => {
  test.use({ allowedConsoleErrors: /^Refused to apply a stylesheet\b/ });

  // The fold is a dashed line between the link and the stub, with a notch at
  // each end cut out of the card: the page shows through on the card's edge
  // line and inside it, so no straight edge runs across the notch.
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${colorScheme}: a dashed fold ends in two notches cut through the card and its edge`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await ticket(page, info);
      const card = (await page.locator(".ticket-card").boundingBox())!;
      const stub = (await page.locator(".ticket-qr").boundingBox())!;
      const wide = stub.x > card.x + 1;
      expect(await page.locator(".ticket-qr").evaluate((el, wide) =>
        getComputedStyle(el, "::before")[wide ? "borderLeftStyle" : "borderTopStyle"], wide)).toBe("dashed");
      // The light theme's soft shadow falls into the notches, as under a real
      // cut; it is turned off here so the pixels show the cut itself.
      await page.evaluate(() => document.styleSheets[0].insertRule(".ticket-card::after { filter: none !important }"));
      const paper = await rgbAt(page, 2, 2);
      // Each notch: the card edge it cuts, and the step into the card.
      const notches: [number, number, "x" | "y", 1 | -1][] = wide
        ? [[stub.x, card.y, "y", 1], [stub.x, card.y + card.height, "y", -1]]
        : [[card.x, stub.y, "x", 1], [card.x + card.width, stub.y, "x", -1]];
      for (const [x, y, axis, d] of notches) {
        const edge = Math.round(axis === "x" ? x : y) - (d < 0 ? 1 : 0);
        const across = Math.round(axis === "x" ? y : x);
        for (const step of [0, 2 * d]) {
          const at = edge + step;
          const [px, py] = axis === "x" ? [at, across] : [across, at];
          // Within 4 of the paper (rounding); the face or edge differ by 20 or more.
          const rgb = await rgbAt(page, px, py);
          const off = Math.max(...rgb.map((c, i) => Math.abs(c - paper[i])));
          expect(off, `page shows at ${px},${py}: ${rgb} vs ${paper}`).toBeLessThanOrEqual(4);
        }
      }
    });
  }

  test("print drops the notches and the fold", async ({ page }, info) => {
    await ticket(page, info);
    await page.emulateMedia({ media: "print" });
    expect(await page.locator(".ticket-card").evaluate((el) =>
      [getComputedStyle(el, "::before").content, getComputedStyle(el, "::after").content,
        getComputedStyle(el.querySelector(".ticket-qr")!, "::before").content])).toEqual(["none", "none", "none"]);
  });
});

test.describe("Save image", () => {
  test("downloads tuck-<code>.png, a code that scans to the short URL", async ({ page }, info) => {
    // No share sheet, so a touch screen downloads too.
    await page.addInitScript(() => {
      for (const name of ["share", "canShare"]) Object.defineProperty(navigator, name, { configurable: true, value: undefined });
    });
    const { code, short } = await ticket(page, info);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Save image" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(`tuck-${code}.png`);
    const png = await (await download.createReadStream()).toArray();
    expect(await decodePng(page, Buffer.concat(png))).toBe(short);
  });

  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true, isMobile: true });

    test("hands the PNG to the share sheet when it takes files", async ({ page }, info) => {
      await stubShare(page, "ok", true);
      // The page fetches the PNG on load, ready for the press.
      const fetched = page.waitForResponse((r) => r.url().endsWith("/qr.png")).catch(() => null);
      const { code } = await ticket(page, info);
      test.skip(!(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)), "this browser reports a fine pointer");
      await fetched;
      await twoFrames(page);
      await page.getByRole("link", { name: "Save image" }).click();
      await expect.poll(() => shareCalls(page)).toEqual([{ files: [`tuck-${code}.png image/png true`] }]);
    });
  });

  test("the menu holds Copy image where the clipboard takes PNGs, and Print", async ({ page, browserName }, info) => {
    await ticket(page, info);
    const more = page.getByRole("button", { name: "Copy image or print" });
    test.skip(!(await page.evaluate(() => matchMedia("(pointer: fine)").matches)), "the menu shows for a fine pointer only");
    await expect(more).toBeVisible();
    await page.evaluate(() => {
      const w = window as unknown as { printed: number };
      w.printed = 0;
      window.print = () => void w.printed++;
    });
    await more.click();
    const copyImage = page.getByRole("button", { name: "Copy image", exact: true });
    const supported = await page.evaluate(() => typeof ClipboardItem === "function" && !!ClipboardItem.supports?.("image/png"));
    if (supported) {
      await expect(copyImage).toBeVisible();
      await copyImage.click();
      await expect(page.locator("#save-menu")).toBeHidden();
      if (browserName === "chromium") await expect(page.locator("#announce")).toHaveText("Image copied");
      await more.click();
    } else {
      await expect(copyImage).toBeHidden();
    }
    await page.getByRole("button", { name: "Print", exact: true }).click();
    await expect(page.locator("#save-menu")).toBeHidden();
    expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  });

  test.describe("in a 360px window", () => {
    test.use({ viewport: { width: 360, height: 800 } });

    test("the split button fits inside the stub, beside the code", async ({ page }, info) => {
      await ticket(page, info);
      const more = page.getByRole("button", { name: "Copy image or print" });
      test.skip(!(await page.evaluate(() => matchMedia("(pointer: fine)").matches)), "the menu shows for a fine pointer only");
      await expect(more).toBeVisible();
      const box = (sel: string) => page.locator(sel).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width };
      });
      const stub = await page.locator(".ticket-qr").evaluate((el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return { left: r.left + parseFloat(s.paddingLeft), right: r.right - parseFloat(s.paddingRight) };
      });
      const code = await box("#qr-code");
      const save = await box("#save-image");
      const menu = await box(".save-more");
      expect(save.left, "Save image starts after the code").toBeGreaterThanOrEqual(code.right);
      expect(menu.right, "the menu half ends inside the stub").toBeLessThanOrEqual(stub.right + 0.5);
      expect(menu.width).toBeGreaterThanOrEqual(40);
      expect(code.left).toBeGreaterThanOrEqual(stub.left - 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  });

  test("print shows only the QR code and the short link, black on white", async ({ page }, info) => {
    const { short } = await ticket(page, info);
    await page.emulateMedia({ media: "print", colorScheme: "dark" });
    for (const hidden of [".site-header", ".ticket-nav", ".ticket-facts", ".ticket-actions", ".save", ".site-footer"]) {
      await expect(page.locator(hidden), hidden).toBeHidden();
    }
    await expect(page.getByRole("img", { name: `QR code for ${short}` })).toBeVisible();
    await expect(page.locator(".ticket-title [data-short-url]")).toBeVisible();
    // The theme's colors transition, so wait for them to settle.
    await expect.poll(() => page.evaluate(() =>
      [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector(".ticket-title")!).color]))
      .toEqual(["rgb(255, 255, 255)", "rgb(0, 0, 0)"]);
  });
});

test("a row is one link to its ticket, with Copy as its only button", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  const code = await seed(page, destination);
  await page.goto("/links");
  const row = rowFor(page, destination);
  const short = `${new URL(page.url()).origin}/${code}`;
  await expect(row.getByRole("link")).toHaveCount(1);
  await expect(row.getByRole("link", { name: `Details for ${short}` })).toHaveAttribute("href", `/links/${code}`);
  await expect(row.getByRole("button")).toHaveCount(1);
  await expect(row.getByRole("button", { name: `Copy ${short}` })).toBeVisible();
  // A click anywhere but Copy opens the ticket: the link's ::after covers
  // the row, so click the destination's place, not the element.
  const dest = (await row.locator(".link-url").boundingBox())!;
  await page.mouse.click(dest.x + 4, dest.y + dest.height / 2);
  await expect(page).toHaveURL(`/links/${code}`);
});

test.describe("JS disabled", () => {
  test.use({ javaScriptEnabled: false });

  test("the ticket shows the QR code and Save image downloads it; Copy, Share and the menu hide", async ({ page }, info) => {
    const { code, short } = await ticket(page, info);
    await expect(page.locator(".ticket-open")).toHaveAttribute("href", short);
    const qr = page.getByRole("img", { name: `QR code for ${short}`, exact: true });
    await expect(qr).toBeVisible();
    expect(await qr.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    for (const hidden of [".copy", ".share", ".save-more"]) await expect(page.locator(hidden), hidden).toBeHidden();
    // The code is a link to the full-size SVG.
    await expect(page.getByRole("link", { name: `Show the QR code for ${short} full size` }))
      .toHaveAttribute("href", `/links/${code}/qr.svg`);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name: "Save image" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(`tuck-${code}.png`);
    const png = await (await download.createReadStream()).toArray();
    expect(await decodePng(page, Buffer.concat(png))).toBe(short);
  });
});

// The server's UTC time is longer than the script's local one; both keep
// Code, Created and Clicks in one row on a phone.
for (const javaScriptEnabled of [true, false]) {
  test.describe(`${javaScriptEnabled ? "with" : "without"} JS at 360px`, () => {
    test.use({ javaScriptEnabled, viewport: { width: 360, height: 800 } });

    test("the ticket's code, created time and clicks share one row", async ({ page }, info) => {
      await ticket(page, info);
      if (!javaScriptEnabled) await expect(page.locator(".ticket-facts time")).toHaveText(/ UTC$/);
      const tops = await page.locator(".ticket-facts dt").evaluateAll((dts) =>
        dts.slice(1).map((dt) => `${dt.textContent} ${Math.round(dt.getBoundingClientRect().top)}`));
      expect(tops.map((t) => t.split(" ")[0])).toEqual(["Code", "Created", "Clicks"]);
      expect(new Set(tops.map((t) => t.split(" ")[1])).size, tops.join(", ")).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  });
}
