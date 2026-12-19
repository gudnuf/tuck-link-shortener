// PLAN.md §8 E2E: invalid input, taken alias, alias creation, 404 page.
import { aliasField, create, expect, field, formError, rowFor, seed, shorten, test, ticketShort, uniqueUrl } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

async function oneFormOneList(page: import("@playwright/test").Page) {
  await expect(page.locator("#create-form")).toHaveCount(1);
  await expect(page.locator("#links")).toHaveCount(1);
}

test("invalid input shows the server message, focuses the field, keeps the input and the list", async ({ page }, info) => {
  const existing = uniqueUrl(info);
  await seed(page, existing);
  await page.goto("/");
  await oneFormOneList(page);
  const rows = () => page.locator("#links tbody tr").evaluateAll((trs) => trs.map((tr) => tr.id));
  const before = await rows();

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
  expect(await rows()).toEqual(before);
  await expect(page).toHaveURL(/\/$/);
});

test("the fields cannot change while a create is in flight, so a 422 shows what was sent", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let sent = new URLSearchParams();
  await page.route("**/links", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent = new URLSearchParams(route.request().postData() ?? "");
    await gate;
    await route.fallback();
  });
  await field(page).fill("example.com/sent");
  await aliasField(page).fill("sent-alias");
  await shorten(page).click();
  await expect(page.locator("#create-form")).toHaveAttribute("data-state", "pending");
  for (const [input, value] of [[field(page), "example.com/sent"], [aliasField(page), "sent-alias"]] as const) {
    await expect(input).not.toBeEditable();
    await input.click();
    await page.keyboard.type("x");
    await expect(input).toHaveValue(value);
  }
  release();
  await expect(formError(page)).toContainText("Add https:// to the start");
  expect([sent.get("url"), sent.get("alias")]).toEqual(["example.com/sent", "sent-alias"]);
  await expect(field(page)).toHaveValue("example.com/sent");
  await expect(aliasField(page)).toHaveValue("sent-alias");
  await expect(field(page)).toBeEditable();
});

test("a taken alias shows a 409 message in place; fixing it opens the new link's ticket", async ({ page }, info) => {
  const alias = `t${Date.now().toString(36)}${info.workerIndex}${info.project.name.length}`;
  const origin = new URL(page.url()).origin;
  await create(page, uniqueUrl(info), alias);
  await expect(page.locator(".ticket .badge")).toHaveText("Created");
  expect(await ticketShort(page)).toBe(`${origin}/${alias}`);
  await page.goto("/");
  await expect(field(page)).toHaveValue("");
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
  await oneFormOneList(page);
  // The error swapped in place: the page was not reloaded.
  expect(await page.evaluate(() => (window as unknown as { marker?: number }).marker)).toBe(7);

  await aliasField(page).fill(`${alias}-2`);
  await shorten(page).click();
  await expect(page).toHaveURL(`${origin}/links/${alias}-2`);
  expect(await ticketShort(page)).toBe(`${origin}/${alias}-2`);
});

test("an unknown code or ticket shows the 404 page and its home link returns to the workspace", async ({ page }) => {
  for (const path of ["/no-such-link-here", "/links/no-such-link-here"]) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(404);
    await expect(page.locator("main")).toHaveAttribute("data-state", "404");
  }
  await page.getByRole("link", { name: "Make a short link" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(field(page)).toBeVisible();
});
