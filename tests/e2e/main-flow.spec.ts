// PLAN.md §8 E2E: the main flow from an empty state, through the ticket. It
// needs a database no other test touches, so it boots its own Tuck with a
// fresh state directory.
import type { Page } from "@playwright/test";
import { DEST_ORIGIN, expect, field, seed, shorten, tabKey, test } from "./fixtures";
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

test("create, copy, open, return: the ticket, then the list with the count", async ({ page, browserName }) => {
  const destination = `${DEST_ORIGIN}/landing/deep?x=1&y=two#frag`;
  await page.goto(`${tuck.origin}/`);
  await expect(page.locator("#links")).toHaveAttribute("data-state", "empty");
  await expect(page.locator("#links").getByRole("row")).toHaveCount(0);

  await field(page).fill(destination);
  await shorten(page).click();

  // The ticket: its own address, with ?created=1 dropped once shown.
  await expect(page).toHaveURL(new RegExp(`^${tuck.origin}/links/[a-km-np-z2-9]{6}$`));
  const code = page.url().split("/").pop()!;
  const short = `${tuck.origin}/${code}`;
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText(`Created ${short}`);
  await expect(heading).toBeFocused();
  await expect(page.locator(".ticket-dest dd")).toHaveText(destination);
  await expect(page.locator(".ticket [data-count]")).toHaveText("0");
  await expect(page.locator("#links")).toHaveCount(0);

  const copy = page.getByRole("button", { name: "Copy link" });
  await expect(copy).toBeInViewport();
  await copy.click();
  await expect(copy).toHaveAttribute("data-state", "copied");
  await expect(copy).toHaveText("Copy link");
  if (browserName === "chromium") {
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(short);
  }

  const open = page.getByRole("link", { name: `Open ${short} in a new tab` });
  await expect(open).toHaveAttribute("href", short);
  const [popup] = await Promise.all([page.waitForEvent("popup"), open.click()]);
  await expect(popup).toHaveTitle("Destination");
  await expect(popup.locator("#path")).toHaveText("/landing/deep");
  await expect(popup.locator("#query")).toHaveText("?x=1&y=two");
  await expect(popup.locator("#fragment")).toHaveText("#frag");
  await popup.close();
  await page.bringToFront();

  // Links goes back to the list, which shows the click.
  await page.getByRole("link", { name: "Links" }).click();
  await expect(page).toHaveURL(`${tuck.origin}/`);
  const row = page.locator("#links tbody").getByRole("row");
  await expect(row).toHaveCount(1);
  await expect(row.locator("[data-count]")).toHaveText("1");

  // The row opens the same ticket, without the badge and without a click.
  await row.getByRole("link", { name: `Details for ${short}` }).click();
  await expect(page).toHaveURL(`${tuck.origin}/links/${code}`);
  await expect(heading).toHaveText(short);
  await expect(heading).not.toBeFocused();
  await expect(page.locator(".ticket [data-count]")).toHaveText("1");
  await expect(page.getByRole("link", { name: "Shorten another" })).toHaveCount(0);
  await page.getByRole("link", { name: "Links" }).click();
  await expect(page).toHaveURL(`${tuck.origin}/`);
  await expect(field(page)).toHaveValue("");
  await expect(page.locator("#links tbody [data-count]")).toHaveText("1");
});

// One Tab press: the newly focused stop, and whether a focus ring (a solid
// outline of 2px or more on the element, its ::after, as a row's stretched
// link draws it, or one of two ancestors, as a field rings its input)
// appears with focus and goes without it.
async function tab(page: Page) {
  await page.keyboard.press(tabKey(page));
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    if (el === document.body) return null;
    const chain = [el, el.parentElement, el.parentElement?.parentElement].filter(Boolean) as HTMLElement[];
    const solid = (s: CSSStyleDeclaration) => s.outlineStyle === "solid" && parseFloat(s.outlineWidth) >= 2;
    const rings = () =>
      chain.filter((n) => solid(getComputedStyle(n))).length + (solid(getComputedStyle(el, "::after")) ? 1 : 0);
    const focused = rings();
    el.blur();
    const blurred = rings();
    el.focus({ focusVisible: true } as FocusOptions);
    return { name: el.id || [el.tagName.toLowerCase(), ...el.classList].join("."), shows: focused > blurred };
  });
}

async function tabUntil(page: Page, last: string) {
  const stops: string[] = [];
  for (let i = 0; i < 30; i++) {
    const stop = await tab(page);
    if (!stop) break;
    expect(stop.shows, `${stop.name} shows a focus indicator`).toBe(true);
    stops.push(stop.name);
    if (stop.name === last) break;
  }
  return stops;
}

// Seeds its own link, so it passes alone or after the flow above.
test("keyboard: every stop shows a focus indicator, on the list, the ticket and About", async ({ page }) => {
  // Zero-length transitions, so the focused and blurred looks compare at once.
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Share shows only where the browser has a share sheet; leave it out here.
  await page.addInitScript(() => Object.defineProperty(navigator, "share", { configurable: true, value: undefined }));
  const code = await seed(page, `${DEST_ORIGIN}/keyboard`, "", tuck.origin);
  await page.goto(`${tuck.origin}/`);
  const rows = await page.locator("#links tbody").getByRole("row").count();
  expect(rows).toBeGreaterThan(0);

  expect(await tabUntil(page, "a.source-link")).toEqual([
    "a.brand",
    "button.button.about-toggle",
    "theme-toggle",
    "url",
    "alias",
    "button.button.button-primary",
    "a.button.all-links",
    "refresh",
    ...Array.from({ length: rows }, () => ["a.short", "button.button.copy"]).flat(),
    "a.source-link",
  ]);

  await page.goto(`${tuck.origin}/links/${code}`);
  // The save menu's arrow is for a mouse: a fine pointer only.
  const menu = await page.locator(".save-more").isVisible();
  expect(await tabUntil(page, "a.source-link")).toEqual([
    "a.brand",
    "button.button.about-toggle",
    "theme-toggle",
    "back",
    "a.button.ticket-open",
    "button.button.button-primary.copy",
    "a.qr-link",
    "save-image",
    ...(menu ? ["button.button.save-more"] : []),
    "a.source-link",
  ]);

  await page.goto(`${tuck.origin}/`);
  await tabUntil(page, "button.button.about-toggle");
  await page.keyboard.press("Enter");
  await expect(page.locator("#about")).toBeVisible();
  expect(await tabUntil(page, "theme-toggle")).toEqual(["a", "button.button.about-close", "theme-toggle"]);
});
