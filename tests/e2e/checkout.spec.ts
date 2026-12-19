// Paid aliases in the browser (PLAN.md §9, P3): every checkout state against a
// paid-mode Tuck and the fake wallet, in both themes, with axe on each state.
import type { Page } from "@playwright/test";
import { startFakeWallet, type FakeWallet } from "../support/fake-wallet.mjs";
import { DEST_ORIGIN, expect, field, formError, openAlias, shorten, test, uniqueUrl, violations } from "./fixtures";
import { startOwnServer, type OwnServer } from "./own-server";

const SECRET = "test-only-bearer";
const THEMES = ["light", "dark"] as const;
const token = (page: Page) => page.getByLabel("Cashu token");
const pay = (page: Page) => page.getByRole("button", { name: /^Pay 10 sat$/ });
// One locator for every label: the paid page's Copy names its link, as list
// rows do, and the change page's name changes to "Copied" after a press.
const copyButton = (page: Page) => page.getByRole("button", { name: /^Cop(y|ied)\b/ });
const heading = (page: Page) => page.getByRole("heading", { level: 1 });

// The designed answers of this flow: an open checkout (429) and the change
// page before payment (409 is already allowed) or without its wallet (503).
test.use({ allowedConsoleErrors: /status of (429|503)\b/ });

test.describe("paid checkout", () => {
  let tuck: OwnServer;
  let wallet: FakeWallet;
  let reservations = 0;

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    wallet = await startFakeWallet(SECRET);
    tuck = await startOwnServer({ PAID_MODE: "on", WALLET_URL: wallet.url, WALLET_SECRET: SECRET, BOT_SECRET: "test-only-bot" });
  });
  test.afterAll(async () => {
    await tuck?.stop();
    await wallet?.stop();
  });

  const lastOrderId = () => wallet.requests.filter((r) => r.path === "/v1/settle").at(-1)!.body!.order_id;
  const axe = async (page: Page, label: string) => expect.soft(await violations(page), label).toEqual([]);

  // Each reservation is a new requester: no requester cookie and its own
  // address, so the one-open-order and per-address limits never apply.
  async function reserve(page: Page, theme: string, alias: string, destination: string) {
    reservations += 1;
    await page.context().clearCookies();
    await page.context().addCookies([{ name: "theme", value: theme, url: tuck.origin }]);
    await page.context().setExtraHTTPHeaders({ "cf-connecting-ip": `198.51.100.${reservations}` });
    await page.goto(`${tuck.origin}/`);
    await field(page).fill(destination);
    await (await openAlias(page)).fill(alias);
    await shorten(page).click();
    await page.waitForURL(/\/checkout\/[A-Za-z0-9_-]{43}$/);
    await expect(page.locator("html")).toHaveClass(`theme-${theme}`);
  }

  async function refuse(page: Page, value: string, message: RegExp) {
    await token(page).fill(value);
    await pay(page).click();
    await expect(page.locator("#pay-error")).toHaveText(message);
    await expect(token(page)).toBeFocused();
    await expect(token(page)).toHaveAttribute("aria-invalid", "true");
    await expect(token(page)).toHaveValue("");
  }

  for (const theme of THEMES) {
    test(`${theme}: reserve, refusals, checking, then paid with Copy and Open`, async ({ page, context, browserName }, info) => {
      test.setTimeout(120_000);
      const alias = `flow-${theme}-${info.project.name}`;
      // Open is followed for real, so the destination is the local fixture.
      const destination = uniqueUrl(info, DEST_ORIGIN);
      const short = `${tuck.origin}/${alias}`;
      // Nothing but Tuck is loaded, and no request to another origin names the
      // checkout as its referrer (Tuck's own requests may: same-origin policy).
      const requests: { url: string; referer?: string }[] = [];
      context.on("request", (r) => requests.push({ url: r.url(), referer: r.headers().referer }));
      await page.addInitScript(() => {
        const w = window as unknown as { cls: number };
        w.cls = 0;
        new PerformanceObserver((list) => {
          for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
            if (!e.hadRecentInput) w.cls += e.value;
          }
        }).observe({ type: "layout-shift", buffered: true });
      });

      await page.context().addCookies([{ name: "theme", value: theme, url: tuck.origin }]);
      await page.goto(`${tuck.origin}/`);
      await openAlias(page);
      await expect(page.getByText("A custom alias costs 10 sat")).toBeVisible();
      await axe(page, `home with the price, ${theme}`);

      await reserve(page, theme, alias, destination);
      await expect(heading(page)).toHaveText("Pay 10 sat for this alias.");
      await expect(page.locator("[data-short-url]")).toHaveText(short);
      await expect(page.getByText(destination)).toBeVisible();
      await expect(page.locator(`a[href="${destination}"]`)).toHaveCount(0);
      await expect(page.locator("time")).toHaveText(/^\d\d:\d\d UTC$/);
      await expect(token(page)).toBeInViewport();
      await expect(pay(page)).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await axe(page, `reserved, ${theme}`);

      await refuse(page, "not a token", /That is not a Cashu token\. Nothing was spent\./);
      await refuse(page, "cashuAunder", /worth less than the price and fees\. Nothing was spent\./);
      await axe(page, `refused, ${theme}`);
      await refuse(page, "cashuAwrongmint", /Testnut mint only/);
      await refuse(page, "cashuAspent", /already spent/);

      // The wallet has no answer yet: the page says so and polls by itself.
      await token(page).fill("cashuApending");
      await pay(page).click();
      await expect(heading(page)).toHaveText("Checking with the mint.");
      await expect(heading(page)).toBeFocused();
      await expect(page.locator("#checkout")).toHaveAttribute("data-state", "uncertain");
      await expect(page.getByRole("link", { name: "Check now" })).toBeVisible();
      await axe(page, `checking, ${theme}`);
      const before = await page.evaluate(() => (window as unknown as { cls: number }).cls);

      wallet.settleLater(lastOrderId());
      await expect(heading(page)).toHaveText("Paid. Your alias is live.");
      const copy = copyButton(page);
      await expect(copy).toBeFocused();
      await expect(copy).toHaveAccessibleName(`Copy ${short}`);
      await expect(page.getByRole("link", { name: `Open ${short}`, exact: true })).toBeVisible();
      await axe(page, `paid, ${theme}`);
      if (browserName === "chromium") {
        expect(await page.evaluate(() => (window as unknown as { cls: number }).cls), "CLS across the poll swap").toBe(before);
        expect(before, "CLS up to the checking state").toBe(0);
        await copy.click();
        await expect(copy).toHaveText("Copied");
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(short);
      }
      const open = page.getByRole("link", { name: "Open" });
      await expect(open).toHaveAttribute("href", short);
      await expect(open).toHaveAttribute("rel", "noopener noreferrer");
      const [popup] = await Promise.all([context.waitForEvent("page"), open.click()]);
      await popup.close();

      expect(requests.length).toBeGreaterThan(10);
      for (const r of requests) {
        expect(r.url.startsWith(tuck.origin) || r.url === destination || r.url.startsWith(`${DEST_ORIGIN}/`), `first-party ${r.url}`).toBe(true);
        if (!r.url.startsWith(`${tuck.origin}/`)) expect(r.referer ?? "", `referer of ${r.url}`).not.toContain("/checkout/");
      }
      expect(requests.some((r) => r.url === short), "Open went through the short link").toBe(true);
      expect(requests.some((r) => r.url === destination), "the redirect reached the destination").toBe(true);
    });

    test(`${theme}: change is claimed from the paid page; the claim's other answers`, async ({ page, browserName }, info) => {
      test.setTimeout(120_000);
      await reserve(page, theme, `change-${theme}-${info.project.name}`, uniqueUrl(info));
      const checkout = page.url();
      // The token page sends a Referer only to Tuck, and loads nothing else.
      const requests: { url: string; referer?: string }[] = [];
      page.on("request", (r) => requests.push({ url: r.url(), referer: r.headers().referer }));
      const changePage = await page.goto(`${checkout}/change`);
      expect(changePage!.headers()["referrer-policy"]).toBe("same-origin");
      await expect(heading(page)).toHaveText("No change yet.");
      await axe(page, `change before payment (409), ${theme}`);
      await page.getByRole("link", { name: "Back to checkout" }).click();
      await expect(page).toHaveURL(checkout);

      await token(page).fill("cashuAover");
      await pay(page).click();
      await expect(heading(page)).toHaveText("Paid. Your alias is live.");
      await expect(page.getByText("Your change of 5 sat is held for you.")).toBeVisible();
      await axe(page, `paid with change, ${theme}`);
      const orderId = lastOrderId();
      await page.getByRole("link", { name: "Claim your change" }).click();
      await expect(heading(page)).toHaveText("Your change is 5 sat.");
      const change = page.getByLabel("Cashu token, 5 sat");
      await expect(change).toHaveValue(`cashuBchange_${orderId}`);
      await expect(change).toHaveAttribute("readonly", "");
      await expect(page.getByText(/Redeem this token in a Cashu wallet soon\./)).toBeVisible();
      const copy = copyButton(page);
      await expect(copy).toBeFocused();
      await axe(page, `change, ${theme}`);
      if (browserName === "chromium") {
        await copy.click();
        await expect(copy).toHaveText("Copied");
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`cashuBchange_${orderId}`);
      }

      for (const [state, title] of [["spent", "This change is redeemed."], ["expired", "The claim window has closed."]] as const) {
        wallet.claimStates.set(orderId, state);
        await page.reload();
        await expect(heading(page)).toHaveText(title);
        await expect(page.locator("textarea")).toHaveCount(0);
        await axe(page, `change ${state}, ${theme}`);
      }
      wallet.claimStates.delete(orderId);
      wallet.offline = true;
      try {
        await page.reload();
        await expect(heading(page)).toHaveText("Tuck could not reach its wallet.");
        await axe(page, `change without the wallet (503), ${theme}`);
      } finally {
        wallet.offline = false;
      }
      await page.getByRole("link", { name: "Try again" }).click();
      await expect(heading(page)).toHaveText("Your change is 5 sat.");
      for (const r of requests) expect(r.url.startsWith(`${tuck.origin}/`), `first-party ${r.url}`).toBe(true);
    });

    test(`${theme}: an open checkout blocks a second alias; an expired one starts again`, async ({ page }, info) => {
      const alias = `expire-${theme}-${info.project.name}`;
      await reserve(page, theme, alias, uniqueUrl(info));
      const checkout = page.url();
      await page.goto(`${tuck.origin}/`);
      await field(page).fill(uniqueUrl(info));
      await (await openAlias(page)).fill(`${alias}-2`);
      await shorten(page).click();
      await expect(formError(page)).toHaveText(/You already have an open checkout\./);
      await expect(shorten(page)).toBeEnabled();
      await axe(page, `open checkout (429), ${theme}`);

      tuck.sql(`UPDATE orders SET expires_at = 0 WHERE alias = '${alias}'`);
      await page.goto(checkout);
      await expect(heading(page)).toHaveText("This checkout expired.");
      await expect(page.locator("#pay-form")).toHaveCount(0);
      await axe(page, `expired, ${theme}`);
      await page.getByRole("link", { name: "Start again" }).click();
      await expect(page).toHaveURL(`${tuck.origin}/`);
    });
  }

  test("Pay reads Paying… and is disabled while the mint answers", async ({ page }, info) => {
    await reserve(page, "light", `slow-${info.project.name}`, uniqueUrl(info));
    await token(page).fill("cashuAslow");
    await pay(page).click();
    const pending = page.getByRole("button", { name: "Paying…" });
    await expect(pending).toBeDisabled();
    await expect(page.locator("#pay-form")).toHaveAttribute("aria-busy", "true");
    await expect(heading(page)).toHaveText("Paid. Your alias is live.");
  });

  test("a database failure while paying swaps in the unavailable page; Reload shows the payment", async ({ page }, info) => {
    const alias = `down-${info.project.name}`;
    await reserve(page, "light", alias, uniqueUrl(info));
    // A real D1 error after the mint settles: publishing the alias fails.
    tuck.sql(`CREATE TRIGGER fail_${alias.replaceAll("-", "_")} BEFORE UPDATE OF status ON links
      WHEN NEW.code = '${alias}' BEGIN SELECT RAISE(ABORT, 'test: publish fails'); END`);
    try {
      await token(page).fill("cashuAexact");
      await pay(page).click();
      await expect(heading(page)).toHaveText("Tuck could not reach its database.");
      await expect(page.locator("main#checkout")).toHaveAttribute("data-state", "unavailable");
      await expect(heading(page)).toBeFocused();
    } finally {
      tuck.sql(`DROP TRIGGER IF EXISTS fail_${alias.replaceAll("-", "_")}`);
    }
    await page.getByRole("link", { name: "Reload" }).click();
    await expect(heading(page)).toHaveText("Paid. Your alias is live.");
  });

  test.describe("a 503 that names no target", () => {
    test.use({ allowedConsoleErrors: /status of 503\b|^Response Status Error Code 503\b/ });

    test("keeps the Pay form, says where the payment stands and gives Pay back", async ({ page }, info) => {
      await reserve(page, "light", `plain-${info.project.name}`, uniqueUrl(info));
      // The outer handler's plain text, which has no <main> to swap.
      await page.route(/\/checkout\//, (route) => route.request().method() === "POST"
        ? route.fulfill({ status: 503, contentType: "text/plain", body: "Tuck could not reach its database. Try again.\n" })
        : route.continue());
      await token(page).fill("cashuAexact");
      await pay(page).click();
      await expect(page.locator("#pay-error")).toHaveText(
        "Tuck could not take the payment. Reload this page to see whether it went through.");
      await expect(heading(page)).toHaveText("Pay 10 sat for this alias.");
      await expect(pay(page)).toBeEnabled();
      await expect(token(page)).toHaveValue("cashuAexact");
    });
  });

  test.describe("JS disabled", () => {
    test.use({ javaScriptEnabled: false });

    test("the Pay form posts without JS and lands on the paid page", async ({ page }, info) => {
      await reserve(page, "light", `nojs-${info.project.name}`, uniqueUrl(info));
      // Under same-origin the form POST carries Tuck's own Origin, which the
      // unchanged cross-site check accepts; no-referrer would send null.
      const posted = page.waitForResponse((r) => /\/checkout\//.test(r.url()) && r.request().method() === "POST");
      await token(page).fill("cashuAexact");
      await pay(page).click();
      const response = await posted;
      expect(response.request().headers()["origin"]).toBe(tuck.origin);
      expect(response.status()).toBe(200);
      await expect(heading(page)).toHaveText("Paid. Your alias is live.");
    });
  });

  test("with paid mode off the home form names no price", async ({ page }) => {
    await page.goto("/");
    await openAlias(page);
    await expect(page.getByText("costs 10 sat")).toHaveCount(0);
  });
});
