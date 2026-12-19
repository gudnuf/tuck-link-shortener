// Click details (docs/clicks/PLAN.md): a visit through the short link shows up
// on the stats page reached from the row's count, which passes axe and fits
// the viewport.
import AxeBuilder from "@axe-core/playwright";
import { create, expect, test, uniqueUrl } from "./fixtures";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

test("the count opens the link's stats, which show the visit's classes only", async ({ page }, info) => {
  const destination = uniqueUrl(info);
  await page.goto("/");
  const row = await create(page, destination);
  const short = (await row.locator("[data-short-url]").textContent())!;
  const res = await page.request.get(short, {
    headers: { "user-agent": IPHONE, referer: "https://news.example.com/item?id=7" },
    maxRedirects: 0,
  });
  expect(res.status()).toBe(302);

  await row.getByRole("link", { name: "clicks, view stats" }).click();
  await expect(page).toHaveURL(`${short}/stats`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(short.replace(/^https?:\/\//, ""));
  // The details are written after the redirect is sent.
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("1 click in all. 1 in the last 14 days.")).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });

  const bars = (heading: string) =>
    page.locator(".stats-group").filter({ has: page.getByRole("heading", { name: heading }) }).locator(".bar");
  await expect(bars("Devices")).toHaveText(["Mobile1"]);
  await expect(bars("Browsers")).toHaveText(["Safari1"]);
  await expect(bars("Referrers")).toHaveText(["news.example.com1"]);
  const days = page.locator(".days .day");
  await expect(days).toHaveCount(14);
  await expect(days.last()).toHaveText(/^[A-Z][a-z]{2} \d{1,2}: 1 click$/);
  const strip = await page.locator(".days").boundingBox();
  expect(strip!.height).toBeLessThan(100);
  await expect(page.locator("main")).not.toContainText("item?id=7");

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  await page.getByRole("link", { name: "All links" }).click();
  await expect(page).toHaveURL("/");
});
