// Password-protected notes (docs/notes/PLAN.md): the editor's live preview,
// the htmx save, the password page, the lockout, the list row and axe in both
// themes.
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, formError, test } from "./fixtures";

// A wrong password (403) and the lockout (429) are designed full-page answers.
test.use({ allowedConsoleErrors: /status of (403|429)\b/ });

const PASSWORD = "correct horse battery";
const alias = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const editor = (page: Page) => page.getByRole("textbox", { name: "Note (markdown)" });
const preview = (page: Page) => page.locator("#note-preview");
const passwordField = (page: Page) => page.getByLabel(/^Password/);

async function write(page: Page, text: string, code: string) {
  await page.goto("/notes");
  await editor(page).fill(text);
  await passwordField(page).fill(PASSWORD);
  await page.locator("summary", { hasText: "Custom alias (optional)" }).click();
  await page.getByRole("textbox", { name: "Custom alias (optional)" }).fill(code);
}

// Server-side create, for tests about the password page.
async function seed(page: Page, origin: string, code: string) {
  const res = await page.request.post("/notes", {
    form: { body: "seeded", password: PASSWORD, alias: code },
    headers: { origin },
    maxRedirects: 0,
  });
  expect(res.status()).toBe(303);
}

async function violations(page: Page) {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))),
  );
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(" ")) }));
}

test("write with a live preview, save, then unlock with the password", async ({ page }) => {
  const code = alias();
  await write(page, "# Plan\n\nMeet at **noon**. <script>alert(1)</script> [x](javascript:alert(1))", code);
  await expect(preview(page).locator("h1")).toHaveText("Plan");
  await expect(preview(page).locator("strong")).toHaveText("noon");
  await expect(preview(page)).toContainText("<script>alert(1)</script>");
  await expect(preview(page).locator("a")).toHaveCount(0);

  await page.getByRole("button", { name: "Save note" }).click();
  const created = page.locator("#note-created");
  await expect(created).toContainText(`/${code}`);
  await expect(created.getByRole("button", { name: /^Copy / })).toBeFocused();
  await expect(page.locator("#announce")).toHaveText("Note saved");

  await page.goto(`/${code}`);
  await expect(page.getByRole("heading", { name: "This note is behind a password." })).toBeVisible();
  await expect(passwordField(page)).toBeFocused();
  await passwordField(page).fill("not the password");
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(formError(page)).toHaveText("That password is wrong. 4 tries left before a 60-second wait.");
  await expect(passwordField(page)).toBeFocused();
  await expect(passwordField(page)).toHaveValue("");

  await passwordField(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator("#note h1")).toHaveText("Plan");
  await expect(page.locator("#note strong")).toHaveText("noon");

  await page.goto("/");
  const row = page.locator("#links").getByRole("row").filter({ hasText: `/${code}` });
  await expect(row).toContainText("Note");
  await expect(row.locator("[data-count]")).toHaveText("1");
});

test("a rejected note keeps the text and its preview, and a fix saves without a reload", async ({ page }) => {
  const code = alias();
  await write(page, "keep **this**", code);
  await passwordField(page).fill("short");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(formError(page)).toHaveText("Use a password of at least 8 characters.");
  await expect(editor(page)).toHaveValue("keep **this**");
  await expect(preview(page).locator("strong")).toHaveText("this");
  await expect(passwordField(page)).toBeFocused();
  await passwordField(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.locator("#note-created")).toContainText(`/${code}`);
});

test.describe("an unexpected error", () => {
  test.use({
    allowedConsoleErrors:
      /^(Failed to load resource: the server responded with a status of 500\b.*|Response Status Error Code 500 from \/notes\b.*)$/,
  });

  test("while saving says the note was not saved", async ({ page }) => {
    await write(page, "keep me", alias());
    await page.route("**/notes", (route) =>
      route.request().method() === "POST" ? route.fulfill({ status: 500, body: "boom" }) : route.continue());
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(formError(page)).toHaveText("Tuck could not save that note. Try again.");
    await expect(page.getByRole("button", { name: "Save note" })).toBeEnabled();
    await expect(editor(page)).toHaveValue("keep me");
  });
});

test("five wrong passwords lock the note and say for how long", async ({ page, baseURL }) => {
  const code = alias();
  await seed(page, new URL(baseURL!).origin, code);
  await page.goto(`/${code}`);
  for (let i = 0; i < 5; i++) {
    await passwordField(page).fill("wrong-password");
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(formError(page)).not.toBeEmpty();
  }
  await expect(formError(page)).toHaveText("Too many wrong passwords. Try again in 60 seconds.");
  await passwordField(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock" }).click();
  await expect(formError(page)).toContainText("Too many wrong passwords.");
  await expect(page.locator("#note")).toHaveCount(0);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("saving lands on the list with the note marked just created", async ({ page }) => {
    const code = alias();
    await write(page, "plain", code);
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page).toHaveURL(new RegExp(`/\\?created=${code}$`));
    const row = page.locator("#links").getByRole("row").filter({ hasText: `/${code}` });
    await expect(row).toHaveAttribute("data-state", "just-created");
    await expect(row).toContainText("Note");
  });
});

test.describe("accessibility", () => {
  // axe measures settled colors; the first-paint fade would read as low contrast.
  test.use({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"] as const) {
    test(`${theme}: the editor, the saved link, the password page and the note have no axe violations`, async ({ page, baseURL }) => {
      await page.context().addCookies([{ name: "theme", value: theme, url: baseURL! }]);
      const code = alias();
      await write(page, "# Title\n\nSome *text*, `code`, a [link](https://example.com/).\n\n> quoted\n\n- one\n- two", code);
      await expect(preview(page).locator("h1")).toHaveText("Title");
      expect.soft(await violations(page), `editor, ${theme}`).toEqual([]);
      await page.getByRole("button", { name: "Save note" }).click();
      await expect(page.locator("#note-created")).toBeVisible();
      expect.soft(await violations(page), `saved, ${theme}`).toEqual([]);
      await page.goto(`/${code}`);
      await passwordField(page).fill("wrong-password");
      await page.getByRole("button", { name: "Unlock" }).click();
      await expect(formError(page)).not.toBeEmpty();
      expect.soft(await violations(page), `wrong password, ${theme}`).toEqual([]);
      await passwordField(page).fill(PASSWORD);
      await page.getByRole("button", { name: "Unlock" }).click();
      await expect(page.locator("#note h1")).toHaveText("Title");
      expect.soft(await violations(page), `note, ${theme}`).toEqual([]);
    });
  }
});
