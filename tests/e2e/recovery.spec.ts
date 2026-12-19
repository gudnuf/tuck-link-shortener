// Release review fixes: responses the form did not expect, a link saved while
// the list read failed, list updates that arrive out of order or race a
// create, pages without a list, the clipboard fallback, and quiet motion.
import type { Page, Route } from "@playwright/test";
import { create, expect, field, formError, openAlias, rowFor, shorten, test, uniqueUrl } from "./fixtures";

const SAVE_ERROR = "Tuck could not save that link. Try again.";
const frames = (page: Page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))));
// The click count a /links fragment holds for one short URL.
const countIn = (html: string, short: string) =>
  html.match(new RegExp(`data-short-url>${short.replace(/[.?]/g, "\\$&")}</code>[\\s\\S]*?<span data-count>(\\d+)</span>`))?.[1];
type Recorded = { recorded?: string[] };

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
      await page.goto("/");
      const kept = await create(page, uniqueUrl(info));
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
      await expect(kept).toHaveCount(1);
      await expect(page.locator("#links")).toHaveAttribute("data-state", "list");
    });
  }
});

test("a link saved while the list read failed is shown and focused; Refresh restores the list", async ({ page }, info) => {
  await page.goto("/");
  const older = await create(page, uniqueUrl(info));
  const destination = uniqueUrl(info);
  // The server answers this shape when D1 fails between the insert and the
  // list read (tests/unit/test_entry.py). The real 201 is cut down to it: the
  // new row alone, the unavailable note and state.
  await page.route("**/links", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const res = await route.fetch();
    const body = (await res.text())
      .replace('data-state="list"', 'data-state="unavailable"')
      .replace("<table", '<div class="unavailable">\n<p>The full list could not load. Refresh to try again.</p>\n</div>\n<table')
      .replace(/(<tbody[^>]*>\n<tr[\s\S]*?<\/tr>\n)[\s\S]*?(<\/tbody>)/, "$1$2");
    await route.fulfill({ response: res, body });
  });
  await field(page).fill(destination);
  await shorten(page).click();
  const row = rowFor(page, destination);
  await expect(row).toHaveCount(1);
  await expect(page.locator("#links")).toHaveAttribute("data-state", "unavailable");
  await expect(older).toHaveCount(0);
  await expect(row.getByRole("button", { name: /^Copy/ })).toBeFocused();
  await expect(page.locator("#announce")).toHaveText("Short link created");
  await expect(shorten(page)).toBeEnabled();

  await page.unroute("**/links");
  await page.locator("#refresh").click();
  await expect(page.locator("#links")).toHaveAttribute("data-state", "list");
  await expect(page.locator("#links .unavailable")).toHaveCount(0);
  await expect(older).toHaveCount(1);
  const ids = await page.locator("#links tbody tr").evaluateAll((trs) => trs.map((tr) => tr.id));
  expect(ids.indexOf((await row.getAttribute("id"))!)).toBeLessThan(ids.indexOf((await older.getAttribute("id"))!));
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
    const destination = uniqueUrl(info);
    await page.goto("/");
    const row = await create(page, destination);
    const short = (await row.locator("[data-short-url]").textContent())!.trim();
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

  test("a refresh that started before a create cannot clear the new row's highlight", async ({ page }, info) => {
    await page.clock.install();
    await page.goto("/");
    const hold = await holdFirstListResponse(page);
    await page.locator("#refresh").click();
    await hold.body;

    const row = await create(page, uniqueUrl(info));
    await expect(row).toHaveAttribute("data-state", "just-created");
    const late = page.waitForResponse((r) => r.url().endsWith("/links") && r.request().method() === "GET");
    hold.release();
    await late;
    await frames(page);
    await expect(row).toHaveAttribute("data-state", "just-created");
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
    await expect(page.locator("#announce")).toHaveText("Short link created");
  });

  test("a changed count does not animate", async ({ page }, info) => {
    const destination = uniqueUrl(info);
    const res = await page.request.post("/links", { form: { url: destination }, maxRedirects: 0 });
    const code = new URL(res.headers().location!, "http://x").searchParams.get("created");
    await page.goto("/");
    const count = rowFor(page, destination).locator("[data-count]");
    await expect(count).toHaveText("0");
    // The first-paint mark fold-in ends first.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    await page.request.get(`/${code}`, { maxRedirects: 0 });
    await page.locator("#refresh").click();
    await expect(count).toHaveText("1");
    const running = await page.evaluate(() =>
      document.getAnimations().map((a) => `${(a.effect as KeyframeEffect).target?.nodeName} ${(a as CSSAnimation).animationName ?? "script"}`),
    );
    expect(running).toEqual([]);
  });

  test("slow responses still land: an automatic refresh never overlaps another", async ({ page }, info) => {
    await page.clock.install();
    await page.goto("/");
    const row = await create(page, uniqueUrl(info));
    const short = (await row.locator("[data-short-url]").textContent())!.trim();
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
    await page.goto("/");
    const row = await create(page, uniqueUrl(info));
    await row.locator("[data-count]").evaluate((el) => {
      const text = el.firstChild!;
      getSelection()!.setBaseAndExtent(text, 0, text, text.textContent!.length);
    });
    const listed = page.waitForResponse((r) => r.url().endsWith("/links") && r.request().method() === "GET");
    await page.clock.runFor(15_000);
    await listed;
    await frames(page);
    await expect(row).not.toHaveAttribute("data-state", /.*/);
    expect(await page.evaluate(() => getSelection()?.toString())).toBe("0");
  });

  test("the 404 page never requests the list", async ({ page }) => {
    await page.clock.install();
    let lists = 0;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/links") lists++;
    });
    await page.goto("/nope42");
    await expect(page.locator('main[data-state="404"]')).toBeVisible();
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.clock.runFor(60_000);
    await frames(page);
    expect(lists).toBe(0);
  });
});

test.describe("motion with no reduced-motion preference", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
  });

  test("the first refresh after a create clears the highlight without a transition", async ({ page }, info) => {
    await page.goto("/");
    const row = await create(page, uniqueUrl(info));
    await expect(row).toHaveAttribute("data-state", "just-created");
    // No pointer over any control, so no hover transition can start.
    await page.mouse.move(1, 1);
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    await page.evaluate(() => {
      const w = window as Recorded;
      w.recorded = [];
      document.addEventListener("transitionrun", (e) =>
        w.recorded!.push(`${(e.target as Element).className} ${(e as TransitionEvent).propertyName}`));
    });
    // The update a returning tab starts.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(row).not.toHaveAttribute("data-state", /.*/);
    await frames(page);
    expect(await page.evaluate(() => (window as Recorded).recorded)).toEqual([]);
  });

  test("an error form with a preserved alias appears without the disclosure animation", async ({ page }, info) => {
    await page.goto("/");
    await field(page).fill(uniqueUrl(info));
    // Opening it by hand animates; that motion ends before the submit.
    await (await openAlias(page)).fill("x");
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    await page.evaluate(() => {
      const w = window as Recorded;
      w.recorded = [];
      document.addEventListener("animationstart", (e) => w.recorded!.push(e.animationName));
    });
    await shorten(page).click();
    await expect(page.locator("#create-form")).toHaveAttribute("data-state", "error");
    await expect(page.locator("#alias")).toHaveValue("x");
    await frames(page);
    expect(await page.evaluate(() => (window as Recorded).recorded)).toEqual([]);
  });
});

// Product bug, WebKit only: announce() sets data-state="error" a frame before the
// text, and WebKit never re-matches #announce[data-state="error"]:not(:empty)
// when the text lands, so the toast stays 1px and unseen. Lift after the fix.
const toastBugInWebkit = (browserName: string) =>
  test.fixme(browserName === "webkit", "offline toast never becomes visible in WebKit (stale :not(:empty))");

test.describe("offline toast", () => {
  for (const motion of ["reduce", "no-preference"] as const) {
    // PLAN.md §3: failures never animate, with or without reduced motion.
    test(`with ${motion} motion the toast shows and hides after 6 s without animating`, async ({ page, context, browserName }) => {
      toastBugInWebkit(browserName);
      await page.emulateMedia({ reducedMotion: motion });
      await page.clock.install();
      await page.goto("/");
      await context.setOffline(true);
      await page.locator("#refresh").click();
      const toast = page.locator("#announce");
      await expect(toast).toHaveAttribute("data-state", "error");
      await expect(toast).toBeInViewport();
      expect(await toast.evaluate((el) => el.getAnimations().length)).toBe(0);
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
    test(`Copy selects exactly the short URL when the clipboard is ${name}`, async ({ page }, info) => {
      await page.addInitScript(install);
      await page.goto("/");
      const row = await create(page, uniqueUrl(info));
      const short = (await row.locator("[data-short-url]").textContent())!.trim();
      await row.getByRole("button", { name: /^Copy/ }).click();
      await expect(page.locator("#announce")).toHaveText("Link selected. Copy it with your device's copy command.");
      expect(await page.evaluate(() => getSelection()?.toString())).toBe(short);
      await expect(row.locator("button[data-copy]")).not.toHaveAttribute("data-state", /.*/);
    });
  }
});

test.describe("content security policy", () => {
  // Chromium's wording, then WebKit's, for the same blocked inline script.
  test.use({
    allowedConsoleErrors:
      /^(Executing inline script violates the following Content Security Policy directive\b|Refused to execute a script because its hash, its nonce, or 'unsafe-inline' appears in neither the script-src directive nor the default-src directive\b)/,
  });

  test("a full page blocks an inline script by its CSP header", async ({ page }) => {
    await page.addInitScript(() =>
      addEventListener("securitypolicyviolation", (e) => {
        const w = window as Recorded;
        (w.recorded ??= []).push(`${e.effectiveDirective} ${e.blockedURI}`);
      }));
    // The real page and headers, plus a script htmx never sees.
    await page.route((url) => url.pathname === "/", async (route) => {
      const res = await route.fetch();
      const body = (await res.text()).replace("</body>", "<script>window.ran = 1</script></body>");
      await route.fulfill({ response: res, body });
    });
    await page.goto("/");
    await frames(page);
    expect(await page.evaluate(() => (window as unknown as { ran?: number }).ran)).toBeUndefined();
    expect(await page.evaluate(() => (window as Recorded).recorded)).toEqual(["script-src-elem inline"]);
  });
});

test("htmx runs neither eval nor script tags from a response", async ({ page }, info) => {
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
    const body = (await res.text()).replace("</section>", "<script>window.ran = 1</script></section>");
    await route.fulfill({ response: res, body });
  });
  await create(page, uniqueUrl(info));
  await frames(page);
  expect(await page.evaluate(() => (window as unknown as { ran?: number }).ran)).toBeUndefined();
});
