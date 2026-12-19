// Release review fixes: responses the form did not expect, a link saved while
// the list read failed, list updates that arrive out of order or race a
// create, pages without a list, the clipboard fallback, and quiet motion.
import type { Page, Route } from "@playwright/test";
import { expect, field, formError, rowFor, seed, settled, shorten, test, ticketDest, uniqueUrl } from "./fixtures";

const SAVE_ERROR = "Tuck could not save that link. Try again.";
const frames = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
// The click count a /links fragment holds for one short URL.
const countIn = (html: string, short: string) =>
  html.match(new RegExp(`href="/links/${short.slice(short.lastIndexOf("/") + 1)}"[\\s\\S]*?<span data-count>(\\d+)</span>`))?.[1];
// A link saved over HTTP, then the list that shows it; resolves with its row
// and short URL.
async function listed(page: Page, info: Parameters<typeof uniqueUrl>[0]) {
  const destination = uniqueUrl(info);
  const code = await seed(page, destination);
  await page.goto("/links");
  const row = rowFor(page, destination);
  await expect(row).toHaveCount(1);
  return { row, short: `${new URL(page.url()).origin}/${code}` };
}

test.describe("unexpected responses", () => {
  // htmx logs every error response; that is the case under test here.
  test.use({
    allowedConsoleErrors:
      /^(Failed to load resource: the server responded with a status of (403|503)\b.*|Response Status Error Code (403|503) from \/links\b.*|htmx:afterRequest\b.*)$/,
  });

  const cases = [
    [403, "Cross-site request refused\n"],
    [503, "Tuck could not reach its database. Try again.\n"],
  ] as const;
  for (const [status, body] of cases) {
    test(`a ${status} without the form fragment keeps the list and restores the control`, async ({ page }, info) => {
      // The form is on the home page; its newest row stands for the list.
      await seed(page, uniqueUrl(info));
      await page.goto("/");
      const kept = page.locator(`#${await page.locator("#links tbody tr").first().getAttribute("id")}`);
      const destination = uniqueUrl(info);
      await page.route("**/links", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status, contentType: "text/plain; charset=utf-8", body })
          : route.fallback(),
      );
      await field(page).fill(destination);
      await shorten(page).click();
      await expect(formError(page)).toHaveText(SAVE_ERROR);
      await expect(page.locator("#announce")).toHaveText(SAVE_ERROR);
      await expect(shorten(page)).toHaveText("Shorten");
      await expect(shorten(page)).toBeEnabled();
      await expect(field(page)).toHaveValue(destination);
      await expect(field(page)).toBeEditable();
      await expect(kept).toHaveCount(1);
      await expect(page.locator("#links")).toHaveAttribute("data-state", "list");
    });
  }

  test("a proxy's HTML 503 does not replace the form", async ({ page }, info) => {
    await page.goto("/");
    const destination = uniqueUrl(info);
    await page.route("**/links", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 503, contentType: "text/html; charset=utf-8",
            body: "<html><body><h1>503 Service Temporarily Unavailable</h1></body></html>" })
        : route.fallback(),
    );
    await field(page).fill(destination);
    await shorten(page).click();
    await expect(formError(page)).toHaveText(SAVE_ERROR);
    await expect(page.getByText("503 Service Temporarily Unavailable")).toHaveCount(0);
    await expect(page.locator("#create-form")).toHaveCount(1);
    await expect(field(page)).toHaveValue(destination);
    await expect(shorten(page)).toBeEnabled();
  });
});

test.describe("list updates", () => {
  // Holds the first GET /links until released. `body` resolves once the
  // server has answered it, so a test knows which counts the held response
  // carries before it changes them.
  async function holdFirstListResponse(page: Page) {
    let release!: () => void;
    let fetched!: (body: string) => void;
    let held = false;
    const gate = new Promise<void>((r) => (release = r));
    const body = new Promise<string>((r) => (fetched = r));
    await page.route("**/links", async (route: Route) => {
      if (route.request().method() !== "GET" || held) return route.fallback();
      held = true;
      const res = await route.fetch();
      const text = await res.text();
      fetched(text);
      await gate;
      await route.fulfill({ response: res, body: text });
    });
    return { body, release };
  }

  test("an older response that arrives last does not move a count back", async ({ page }, info) => {
    await page.clock.install();
    const { row, short } = await listed(page, info);
    const count = row.locator("[data-count]");
    const hold = await holdFirstListResponse(page);

    await page.request.get(short, { maxRedirects: 0 });
    await page.locator("#refresh").click();
    expect(countIn(await hold.body, short)).toBe("1");
    await page.request.get(short, { maxRedirects: 0 });
    await page.locator("#refresh").click();
    await expect(count).toHaveText("2");

    const late = page.waitForResponse((r) => r.url().endsWith("/links") && r.request().method() === "GET");
    hold.release();
    await late;
    await frames(page);
    await expect(count).toHaveText("2");
  });

  test("Refresh during a create announces nothing", async ({ page }, info) => {
    await page.goto("/");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route("**/links", async (route) => {
      if (route.request().method() === "POST") await gate;
      await route.fallback();
    });
    await field(page).fill(uniqueUrl(info));
    await shorten(page).click();
    await expect(page.locator("#create-form")).toHaveAttribute("data-state", "pending");
    await page.locator("#refresh").click();
    await frames(page);
    await expect(page.locator("#announce")).toHaveText("");
    release();
    await expect(ticketDest(page)).not.toBeEmpty();
  });

  test("a changed count does not animate", async ({ page }, info) => {
    const { row, short } = await listed(page, info);
    const count = row.locator("[data-count]");
    await expect(count).toHaveText("0");
    // Nothing may still be running from the page load.
    await settled(page);
    await page.request.get(short, { maxRedirects: 0 });
    await page.locator("#refresh").click();
    await expect(count).toHaveText("1");
    // The pressed Refresh arrow turns; nothing else may move.
    const running = await page.evaluate(() =>
      document.getAnimations()
        .filter((a) => !(a.effect as KeyframeEffect).target?.closest("#refresh"))
        .map((a) => `${(a.effect as KeyframeEffect).target?.nodeName} ${(a as CSSAnimation).animationName ?? "script"}`),
    );
    expect(running).toEqual([]);
  });

  test("slow responses still land: an automatic refresh never overlaps another", async ({ page }, info) => {
    await page.clock.install();
    const { row, short } = await listed(page, info);
    const count = row.locator("[data-count]");
    await page.request.get(short, { maxRedirects: 0 });
    // Each response is released only after the next 15 s tick has fired.
    const held: (() => void)[] = [];
    let requests = 0;
    await page.route("**/links", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      requests++;
      const res = await route.fetch();
      await new Promise<void>((r) => held.push(r));
      await route.fulfill({ response: res });
    });
    for (let tick = 0; tick < 4; tick++) {
      const earlier = held.splice(0);
      await page.clock.runFor(15_000);
      // Time for a request this tick started to reach the route.
      await page.waitForTimeout(500);
      earlier.forEach((release) => release());
      await frames(page);
    }
    await expect(count).toHaveText("1");
    expect(requests).toBe(2);
  });

  test("a refresh that changes no count keeps a selected count", async ({ page }, info) => {
    await page.clock.install();
    const { row } = await listed(page, info);
    await row.locator("[data-count]").evaluate((el) => {
      const text = el.firstChild!;
      getSelection()!.setBaseAndExtent(text, 0, text, text.textContent!.length);
    });
    const polled = page.waitForResponse((r) => r.url().endsWith("/links") && r.request().method() === "GET");
    await page.clock.runFor(15_000);
    await polled;
    await frames(page);
    await expect(row).not.toHaveAttribute("data-state", /.*/);
    expect(await page.evaluate(() => getSelection()?.toString())).toBe("0");
  });

  test("the 404 page never requests the list", async ({ page }) => {
    await page.clock.install();
    let lists = 0;
    // Either list: the home page's (/) or every link's (/links).
    page.on("request", (r) => {
      if (["/", "/links"].includes(new URL(r.url()).pathname)) lists++;
    });
    await page.goto("/nope42");
    await expect(page.locator('main[data-state="404"]')).toBeVisible();
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.clock.runFor(60_000);
    await frames(page);
    expect(lists).toBe(0);
  });
});

test.describe("offline toast", () => {
  for (const motion of ["reduce", "no-preference"] as const) {
    // PLAN.md §3: failures never animate, with or without reduced motion.
    test(`with ${motion} motion the toast shows without animating, gives way to a refresh, and hides after 6 s`, async ({ page, context }) => {
      await page.emulateMedia({ reducedMotion: motion });
      await page.clock.install();
      await page.goto("/");
      const refresh = page.locator("#refresh");
      const toast = page.locator("#announce");
      await context.setOffline(true);
      await refresh.click();
      await expect(toast).toHaveText("Could not refresh. Check your connection and try again.");
      await expect(toast).toHaveAttribute("data-state", "error");
      await expect(toast).toBeInViewport();
      expect((await toast.boundingBox())!.width).toBeGreaterThan(100);
      expect(await toast.evaluate((el) => el.getAnimations().length)).toBe(0);

      await context.setOffline(false);
      await refresh.click();
      // Other tests share this server, so new rows may have arrived meanwhile.
      await expect(toast).toHaveText(/List updated|new link/);
      expect((await toast.boundingBox())!.width).toBeLessThan(5);

      await context.setOffline(true);
      await refresh.click();
      await expect(toast).toHaveAttribute("data-state", "error");
      await page.clock.runFor(6_100);
      await expect(toast).not.toHaveAttribute("data-state", /.*/);
      await context.setOffline(false);
    });
  }
});

test.describe("clipboard fallback", () => {
  const clipboards = {
    missing: () => Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }),
    rejected: () =>
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) },
        configurable: true,
      }),
  };
  for (const [name, install] of Object.entries(clipboards)) {
    test(`Copy selects exactly the short URL when the clipboard is ${name}, in a row and on the ticket`, async ({ page }, info) => {
      await page.addInitScript(install);
      const { row, short } = await listed(page, info);
      await row.getByRole("button", { name: /^Copy/ }).click();
      await expect(page.locator("#announce")).toHaveText("Link selected. Copy it with your device's copy command.");
      expect(await page.evaluate(() => getSelection()?.toString())).toBe(short);
      await expect(row.locator("button[data-copy]")).not.toHaveAttribute("data-state", /.*/);

      await page.goto(`/links/${short.slice(short.lastIndexOf("/") + 1)}`);
      await page.getByRole("button", { name: "Copy link" }).click();
      await expect(page.locator("#announce")).toHaveText("Link selected. Copy it with your device's copy command.");
      expect(await page.evaluate(() => getSelection()?.toString())).toBe(short);
    });
  }
});

test("htmx runs neither eval nor script tags from a response", async ({ page }) => {
  await page.goto("/");
  expect(await page.evaluate(() => {
    const config = (window as unknown as { htmx: { config: { allowEval: boolean; allowScriptTags: boolean } } }).htmx.config;
    return [config.allowEval, config.allowScriptTags];
  })).toEqual([false, false]);
  // A fragment that smuggled in a script: htmx must not re-create it (the CSP
  // would block it and log an error, which fails the console guard).
  await page.route("**/links", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const res = await route.fetch();
    const body = (await res.text()).replace("</form>", "<script>window.ran = 1</script></form>");
    await route.fulfill({ response: res, body });
  });
  await field(page).fill("not a url");
  await shorten(page).click();
  await expect(formError(page)).not.toBeEmpty();
  await frames(page);
  expect(await page.evaluate(() => (window as unknown as { ran?: number }).ran)).toBeUndefined();
});
