// Live list updates (PR review): a Refresh button and a 15 s poll while the tab
// is visible. Updates change counts in place and add new rows at the top; they
// never reorder rows and never move focus or scroll. On the home page, rows
// past the five newest leave. The button
// announces; poll ticks are silent. Runs on its own server so "N new links"
// counts only this file's rows.
import type { Browser, Page, TestInfo } from "@playwright/test";
import { expect, field, rowFor, seed, test, uniqueUrl } from "./fixtures";
import { startOwnServer, type OwnServer } from "./own-server";

test.describe.configure({ mode: "serial" });

let tuck: OwnServer;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  tuck = await startOwnServer();
});

test.afterAll(async () => {
  await tuck?.stop();
});

const TICK = 15_000;
const rows = (page: Page) => page.locator("#links tbody").getByRole("row");
const rowIds = (page: Page) => rows(page).evaluateAll((trs) => trs.map((tr) => tr.id));

// Another browser (a second context: separate cookies and storage).
async function elsewhere(browser: Browser, info: TestInfo) {
  const context = await browser.newContext();
  const page = await context.newPage();
  return {
    create: (destination: string) => seed(page, destination, "", tuck.origin),
    async visit(short: string) {
      const res = await context.request.get(short, { maxRedirects: 0 });
      expect(res.status()).toBe(302);
    },
    close: () => context.close(),
    info,
  };
}

async function saved(page: Page, info: TestInfo) {
  return `${tuck.origin}/${await seed(page, uniqueUrl(info), "", tuck.origin)}`;
}
// Runs first, while this server still has no links.
test("Refresh on the empty state adds the first row and keeps focus", async ({ page, request }) => {
  await page.goto(`${tuck.origin}/`);
  await expect(page.locator("#links")).toHaveAttribute("data-state", "empty");
  await request.post(`${tuck.origin}/links`, { form: { url: "https://example.com/first" }, maxRedirects: 0 });
  await page.locator("#refresh").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#announce")).toHaveText("1 new link");
  await expect(page.locator("#links")).toHaveAttribute("data-state", "list");
  await expect(rows(page)).toHaveCount(1);
  await expect(page.locator("#refresh")).toBeFocused();
});

test("a link created elsewhere appears at the top within one tick; order and focus in the form stay", async ({ page, browser }, info) => {
  await page.clock.install();
  await saved(page, info);
  await saved(page, info);
  await page.goto(`${tuck.origin}/`);
  const before = await rowIds(page);
  await field(page).fill("https://example.com/half-typed");
  await field(page).focus();
  const other = await elsewhere(browser, info);
  const destination = uniqueUrl(info);
  await other.create(destination);
  await other.close();

  await page.clock.fastForward(TICK);
  await expect(rowFor(page, destination)).toHaveCount(1);
  const after = await rowIds(page);
  // The home page shows five, so the oldest may leave.
  expect(after.slice(1)).toEqual(before.slice(0, 4));
  expect(after[0]).not.toBe(before[0]);
  await expect(page.locator("#announce")).not.toHaveText(/new link|List updated/);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("https://example.com/half-typed");
});

test("a count bumped elsewhere updates in place; focus and scroll stay put", async ({ page, browser }, info) => {
  await page.clock.install();
  const short = await saved(page, info);
  await page.goto(`${tuck.origin}/`);
  const row = page.locator("#links tbody tr").filter({ has: page.locator(`[data-short-url]`, { hasText: short }) });
  await expect(row.locator("[data-count]")).toHaveText("0");

  // Focus inside the list is the hard case: a row swap would lose it.
  const copy = row.getByRole("button", { name: "Copy" });
  await copy.focus();
  const focused = await copy.elementHandle();
  const scroll = await page.evaluate(() => scrollY);

  const other = await elsewhere(browser, info);
  await other.visit(short);
  await other.visit(short);
  await other.close();

  await page.clock.fastForward(TICK);
  await expect(row.locator("[data-count]")).toHaveText("2");
  expect(await focused!.evaluate((el) => el.isConnected && el === document.activeElement)).toBe(true);
  expect(await page.evaluate(() => scrollY)).toBe(scroll);
});

for (const hold of ["focus", "selection"] as const) {
  test(`a row pushed past the five newest stays while it holds the ${hold}, then leaves`, async ({ page, browser }, info) => {
    await page.clock.install();
    for (let i = 0; i < 5; i++) await saved(page, info);
    await page.goto(`${tuck.origin}/`);
    await expect(rows(page)).toHaveCount(5);
    const oldest = rows(page).last();
    const id = (await oldest.getAttribute("id"))!;
    const short = oldest.locator("[data-short-url]");
    if (hold === "focus") await oldest.getByRole("button", { name: /^Copy / }).focus();
    else await short.evaluate((el) => getSelection()!.selectAllChildren(el));
    const text = (await short.textContent())!;

    const other = await elsewhere(browser, info);
    await other.create(uniqueUrl(info));
    await other.close();
    await page.clock.fastForward(TICK);
    await expect(rows(page)).toHaveCount(6);
    await expect(page.locator(`#${id}`)).toHaveCount(1);
    if (hold === "focus") await expect(oldest.getByRole("button", { name: /^Copy / })).toBeFocused();
    else expect(await page.evaluate(() => getSelection()!.toString())).toBe(text);

    // Let go, the next update drops it.
    if (hold === "focus") await field(page).focus();
    else await page.evaluate(() => getSelection()!.removeAllRanges());
    await page.clock.fastForward(TICK);
    await expect(page.locator(`#${id}`)).toHaveCount(0);
    await expect(rows(page)).toHaveCount(5);
  });
}

test("a list request that never answers does not stop the poll", async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  await page.clock.install();
  const short = await saved(page, info);
  await page.goto(`${tuck.origin}/`);
  const row = page.locator("#links tbody tr").filter({ has: page.locator(`[data-short-url]`, { hasText: short }) });
  // Hold the first list update forever; later ones reach the server.
  let held = false;
  await page.route(`${tuck.origin}/`, (route) => {
    if (route.request().method() === "GET" && !held) {
      held = true;
      return;
    }
    return route.fallback();
  });
  await page.clock.fastForward(TICK);
  await expect.poll(() => held).toBe(true);

  const other = await elsewhere(browser, info);
  await other.visit(short);
  await other.visit(short);
  await other.close();
  // Each check moves the poll on a tick; real time also passes, so this holds
  // whether or not the page's request timeout runs on the fake clock.
  await expect.poll(async () => {
    await page.clock.fastForward(TICK);
    return row.locator("[data-count]").textContent();
  }, { timeout: 60_000 }).toBe("2");
});

test("no request goes out while the page is hidden; polling resumes when visible", async ({ page }) => {
  // Headless Chromium never hides a page, so visibility is overridden here.
  await page.addInitScript(() => {
    const w = window as unknown as { __hidden: boolean };
    w.__hidden = false;
    Object.defineProperty(document, "visibilityState", { get: () => (w.__hidden ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { get: () => w.__hidden });
  });
  await page.clock.install();
  await page.goto(`${tuck.origin}/`);
  const setHidden = (hidden: boolean) =>
    page.evaluate((h) => {
      (window as unknown as { __hidden: boolean }).__hidden = h;
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);

  let requests = 0;
  page.on("request", (r) => {
    if (r.url().startsWith(tuck.origin) && !r.url().includes("/assets/")) requests++;
  });
  await setHidden(true);
  for (let i = 0; i < 4; i++) await page.clock.fastForward(TICK);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
  expect(requests, "no requests while hidden").toBe(0);

  // Becoming visible refreshes at once (the older return-to-tab behaviour)...
  await setHidden(false);
  await expect.poll(() => requests, { message: "refresh on becoming visible" }).toBeGreaterThan(0);
  await page.waitForLoadState("networkidle");
  // ...and only the poll itself can send the next one.
  requests = 0;
  await page.clock.fastForward(TICK);
  await expect.poll(() => requests, { message: "the 15 s poll runs while visible" }).toBeGreaterThan(0);
});

test("the Refresh button updates the list and announces it, without a reload", async ({ page, browser }, info) => {
  await page.goto(`${tuck.origin}/`);
  await page.evaluate(() => ((window as unknown as { marker: number }).marker = 5));
  const refresh = page.locator("#refresh");
  await expect(refresh).toBeVisible();

  await refresh.click();
  await expect(page.locator("#announce")).toHaveText("List updated");

  const other = await elsewhere(browser, info);
  const a = uniqueUrl(info);
  const b = uniqueUrl(info);
  await other.create(a);
  await other.create(b);
  await other.close();
  await refresh.click();
  await expect(rowFor(page, a)).toHaveCount(1);
  await expect(rowFor(page, b)).toHaveCount(1);
  await expect(page.locator("#announce")).toHaveText("2 new links");
  expect(await page.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(5);
});
