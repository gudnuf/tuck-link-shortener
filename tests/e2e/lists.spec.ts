// The home page lists the five newest links and links to /links, the page of
// every link, newest first. Runs on its own server so the counts are exact.
import { expect, seed, test } from "./fixtures";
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

test("the home page shows the five newest; All links shows every link", async ({ page }) => {
  await page.goto(`${tuck.origin}/`);
  await expect(page.getByRole("link", { name: "All links" })).toBeHidden();
  const made: string[] = [];
  for (let i = 1; i <= 7; i++) made.push(await seed(page, `https://example.com/list-${i}`, "", tuck.origin));
  await page.goto(`${tuck.origin}/`);
  await expect(page.getByRole("heading", { level: 2, name: "Recent links" })).toBeVisible();
  const shorts = page.locator("#links tbody [data-short-url]");
  await expect(shorts).toHaveText(made.slice(2).reverse().map((c) => `${tuck.origin}/${c}`));

  await page.getByRole("link", { name: "All links" }).click();
  await expect(page).toHaveURL(`${tuck.origin}/links`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All links");
  await expect(shorts).toHaveText(made.slice().reverse().map((c) => `${tuck.origin}/${c}`));
  await expect(page.locator("#create-form")).toHaveCount(0);
  await expect(page.locator("#refresh")).toHaveAttribute("href", "/links");
  // A row's ticket goes back to this page with Links.
  await page.getByRole("link", { name: `Details for ${tuck.origin}/${made[0]}` }).click();
  // Links goes back only once app.js has run; before that it is a link to /.
  await expect(page).toHaveURL(`${tuck.origin}/links/${made[0]}`);
  await page.waitForLoadState("load");
  await page.getByRole("link", { name: "Links" }).click();
  await expect(page).toHaveURL(`${tuck.origin}/links`);
});

test("Links on a ticket with no list behind it goes to /", async ({ page, context }) => {
  const code = await seed(page, "https://example.com/list-tab", "", tuck.origin);
  // Opened in a new tab from the list: the referrer is the list, but the tab
  // has no history to go back to.
  await page.goto(`${tuck.origin}/links`);
  const [tab] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("link", { name: `Details for ${tuck.origin}/${code}` }).click({ modifiers: ["ControlOrMeta"] }),
  ]);
  await expect(tab).toHaveURL(`${tuck.origin}/links/${code}`);
  await tab.waitForLoadState("load");
  await tab.getByRole("link", { name: "Links" }).click();
  await expect(tab).toHaveURL(`${tuck.origin}/`);

  // A fresh tab whose referrer names the list, with history behind it that
  // is not the list (about:blank).
  const fresh = await context.newPage();
  await fresh.goto(`${tuck.origin}/links/${code}`, { referer: `${tuck.origin}/links` });
  await fresh.getByRole("link", { name: "Links" }).click();
  await expect(fresh).toHaveURL(`${tuck.origin}/`);
});

test("each page's poll updates its own list: the home page keeps five", async ({ page, browser }) => {
  for (let i = 1; i <= 5; i++) await seed(page, `https://example.com/poll-${i}`, "", tuck.origin);
  await page.clock.install();
  await page.goto(`${tuck.origin}/`);
  const ids = () => page.locator("#links tbody tr").evaluateAll((trs) => trs.map((tr) => tr.id));
  const before = await ids();
  expect(before).toHaveLength(5);
  const other = await browser.newContext();
  const fresh = await seed(await other.newPage(), "https://example.com/list-new", "", tuck.origin);
  await page.clock.fastForward(15_000);
  await expect(page.locator("#links tbody tr").first()).toContainText(`/${fresh}`);
  const after = await ids();
  expect(after).toHaveLength(5);
  expect(after.slice(1)).toEqual(before.slice(0, 4));

  await page.goto(`${tuck.origin}/links`);
  const all = (await ids()).length;
  await seed(await other.newPage(), "https://example.com/list-newer", "", tuck.origin);
  await other.close();
  await page.clock.fastForward(15_000);
  await expect(page.locator("#links tbody tr")).toHaveCount(all + 1);
});
