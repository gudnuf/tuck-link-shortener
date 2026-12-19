// PLAN.md §8 E2E: the main flow from an empty state. It needs a database no
// other test touches, so it boots its own Tuck with a fresh state directory.
import { DEST_ORIGIN, expect, field, shorten, test } from "./fixtures";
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

test("create, copy, open, return: the count follows without a reload", async ({ page, browserName }) => {
  const destination = `${DEST_ORIGIN}/landing/deep?x=1&y=two#frag`;
  await page.goto(`${tuck.origin}/`);
  await expect(page.locator("#links")).toHaveAttribute("data-state", "empty");
  await expect(page.locator("#links").getByRole("row")).toHaveCount(0);
  // Survives only if the page is never reloaded.
  await page.evaluate(() => ((window as unknown as { marker: number }).marker = 42));

  await field(page).fill(destination);
  await shorten(page).click();

  const rows = page.locator("#links tbody").getByRole("row");
  await expect(rows).toHaveCount(1);
  const row = rows.first();
  await expect(row).toHaveAttribute("data-state", "just-created");
  await expect(row.locator("[data-count]")).toHaveText("0");
  const short = (await row.locator("[data-short-url]").textContent())!.trim();
  expect(short).toMatch(new RegExp(`^http://localhost:${tuck.port}/[a-km-np-z2-9]{6}$`));

  const copy = row.getByRole("button", { name: "Copy" });
  await expect(copy).toBeFocused();
  await expect(copy).toBeInViewport();
  await expect(page.locator("#announce")).toHaveText("Short link created");

  await copy.click();
  await expect(row.locator("button[data-copy]")).toHaveAttribute("data-state", "copied");
  if (browserName === "chromium") {
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(short);
  }

  for (const expected of ["1", "2"]) {
    const [popup] = await Promise.all([page.waitForEvent("popup"), row.getByRole("link", { name: "Open" }).click()]);
    await expect(popup).toHaveTitle("Destination");
    await expect(popup.locator("#path")).toHaveText("/landing/deep");
    await expect(popup.locator("#query")).toHaveText("?x=1&y=two");
    await expect(popup.locator("#fragment")).toHaveText("#frag");
    await popup.close();
    await page.bringToFront();
    // Headless pages never become hidden, so the return is signalled the way
    // a real tab switch would signal it.
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(row.locator("[data-count]")).toHaveText(expected);
  }
  expect(await page.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(42);
});

// Runs after the flow above, so the list holds exactly one row.
test("keyboard: every stop from the top to the footer shows a focus indicator", async ({ page }) => {
  // Zero-length transitions, so the focused and blurred looks compare at once.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${tuck.origin}/`);
  await expect(page.locator("#links tbody").getByRole("row")).toHaveCount(1);
  const stops: string[] = [];
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press("Tab");
    // An indicator may be drawn on the element or on a parent (the composer
    // rings the URL field), so the element and two ancestors are compared
    // focused and blurred.
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      if (el === document.body) return null;
      const chain = [el, el.parentElement, el.parentElement?.parentElement].filter(Boolean) as HTMLElement[];
      const look = () =>
        chain
          .map((n) => {
            const s = getComputedStyle(n);
            return `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor} ${s.boxShadow}`;
          })
          .join("|");
      const focused = look();
      el.blur();
      const blurred = look();
      el.focus({ focusVisible: true } as FocusOptions);
      return { name: el.id || [el.tagName.toLowerCase(), ...el.classList].join("."), shows: focused !== blurred };
    });
    if (!stop) break;
    expect(stop.shows, `${stop.name} shows a focus indicator`).toBe(true);
    stops.push(stop.name);
    if (stop.name.includes("source-link")) break;
  }
  expect(stops).toEqual([
    "a.brand",
    "button.button.about-toggle",
    "theme-toggle",
    "url",
    "button.button.button-primary",
    "summary.alias-toggle",
    "refresh",
    "button.button.copy",
    "a.button.open",
    "a.source-link",
  ]);
});
