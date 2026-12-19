// PLAN.md §8 E2E: invalid input, taken alias, alias creation, 404 page.
import { create, expect, field, formError, aliasField, rowFor, shorten, test, uniqueUrl } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

async function oneFormOneList(page: import("@playwright/test").Page) {
  await expect(page.locator("#create-form")).toHaveCount(1);
  await expect(page.locator("#links")).toHaveCount(1);
}

test("invalid input shows the server message, focuses the field, keeps the input and the list", async ({ page }, info) => {
  const existing = uniqueUrl(info);
  await create(page, existing);
  await oneFormOneList(page);

  await field(page).fill("example.com/x");
  await shorten(page).click();
  await expect(formError(page)).toContainText("Add https:// to the start");
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveAccessibleDescription(/Add https:\/\/ to the start/);
  // One announcement only: focus reads the description, so no alert as well.
  await expect(formError(page)).not.toHaveAttribute("role", /.*/);
  await expect(field(page)).toHaveValue("example.com/x");
  await expect(page.locator("#create-form")).toHaveAttribute("data-state", "error");
  await oneFormOneList(page);
  await expect(rowFor(page, existing)).toHaveCount(1);
  await expect(page).toHaveURL(/\/$/);
});

test("a taken alias shows a 409 message and clears the just-created mark; fixing it creates a row that shows /<alias>", async ({ page }, info) => {
  const alias = `t${Date.now().toString(36)}${info.workerIndex}${info.project.name.length}`;
  const first = await create(page, uniqueUrl(info), alias);
  await expect(first).toHaveAttribute("data-state", "just-created");
  await expect(first.getByText("Just created")).toBeVisible();
  await page.evaluate(() => ((window as unknown as { marker: number }).marker = 7));

  const second = uniqueUrl(info);
  await field(page).fill(second);
  await aliasField(page).fill(alias);
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/links") && r.request().method() === "POST"),
    shorten(page).click(),
  ]);
  expect(response.status()).toBe(409);
  await expect(formError(page)).toHaveText("That alias is taken. Try another.");
  await expect(field(page)).toHaveValue(second);
  await expect(aliasField(page)).toHaveValue(alias);
  await expect(aliasField(page)).toHaveAttribute("aria-invalid", "true");
  await expect(rowFor(page, second)).toHaveCount(0);
  await expect(first).not.toHaveAttribute("data-state", /.*/);
  await expect(first.getByText("Just created")).toBeHidden();
  await oneFormOneList(page);

  await aliasField(page).fill(`${alias}-2`);
  await shorten(page).click();
  const row = rowFor(page, second);
  await expect(row).toHaveCount(1);
  await expect(row.locator("[data-short-url]")).toHaveText(`${new URL(page.url()).origin}/${alias}-2`);
  await expect(formError(page)).toBeEmpty();
  expect(await page.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(7);
});

test("an unknown code shows the 404 page and its home link returns to the workspace", async ({ page }) => {
  const res = await page.goto("/no-such-link-here");
  expect(res?.status()).toBe(404);
  await expect(page.locator("main")).toHaveAttribute("data-state", "404");
  await page.getByRole("link", { name: "Make a short link" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(field(page)).toBeVisible();
});
