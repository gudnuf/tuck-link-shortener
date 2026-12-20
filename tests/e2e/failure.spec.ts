// Create failures the UI must recover from: a real database failure (503) and
// a request that never answers (htmx timeout). Each test allows exactly the
// console messages its failure produces; every other test allows none.
import type { Route } from "@playwright/test";
import { aliasField, expect, field, formError, frames, serverRowsFor, shorten, test, ticketDest, uniqueAlias, uniqueUrl } from "./fixtures";
import { useOwnServer } from "./own-server";

test.describe("database failure (503)", () => {
  test.describe.configure({ mode: "serial" });
  test.use({
    allowedConsoleErrors:
      /^(Failed to load resource: the server responded with a status of 503 \(Service Unavailable\)|htmx:afterRequest\b.*)$/,
  });

  const tuck = useOwnServer();

  test("a 503 swaps in the re-rendered form with the input and a retry message; a retry succeeds", async ({ page }, info) => {
    const destination = uniqueUrl(info);
    await page.goto(`${tuck.origin}/`);
    // A real D1 error: the table is renamed away under the running server.
    tuck.sql("ALTER TABLE links RENAME TO links_off");
    try {
      await field(page).fill(destination);
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith("/links") && r.request().method() === "POST"),
        shorten(page).click(),
      ]);
      expect(response.status()).toBe(503);
      await expect(formError(page)).toHaveText("Something went wrong saving your link. Try again.");
      // No field is at fault: Shorten takes focus and the live region speaks.
      await expect(shorten(page)).toBeFocused();
      await expect(page.locator("#announce")).toHaveText("Something went wrong saving your link. Try again.");
      await expect(field(page)).toHaveValue(destination);
      await expect(shorten(page)).toHaveText("Shorten");
      await expect(shorten(page)).toBeEnabled();
      await expect(page.locator("#create-form")).toHaveCount(1);
      await expect(page.locator("#links")).toHaveCount(1);
    } finally {
      tuck.sql("ALTER TABLE links_off RENAME TO links");
    }
    await shorten(page).click();
    await expect(ticketDest(page)).toHaveText(destination);
    expect(await serverRowsFor(page, destination, tuck.origin)).toBe(1);
  });
});

test.describe("request timeout", () => {
  test.use({ allowedConsoleErrors: /^htmx:(timeout|afterRequest)\b/ });

  test("a create that never answers times out, restores the control, and a retry succeeds", async ({ page, browserName }, info) => {
    // Playwright's WebKit never fires an XHR timeout on a routed request, held
    // or slow. WebKit itself does: a timeout against a real hanging server fires.
    test.skip(browserName === "webkit", "page.route suppresses XHR timeouts in Playwright's WebKit");
    test.setTimeout(60_000);
    const destination = uniqueUrl(info);
    await page.goto("/");
    // Hold the first POST forever; htmx's own timeout must give the form back.
    let held: Route | undefined;
    await page.route("**/links", async (route) => {
      if (route.request().method() === "POST" && !held) {
        held = route;
        return;
      }
      await route.fallback();
    });
    await field(page).fill(destination);
    await shorten(page).click();
    await expect(shorten(page)).toBeDisabled();
    await expect(formError(page)).toContainText("Could not reach Tuck", { timeout: 15_000 });
    await expect(shorten(page)).toHaveText("Shorten");
    await expect(shorten(page)).toBeEnabled();
    await expect(field(page)).toHaveValue(destination);
    // The held request never reaches the server.
    await held?.abort().catch(() => {});
    expect(await serverRowsFor(page, destination)).toBe(0);

    await shorten(page).click();
    await expect(ticketDest(page)).toHaveText(destination);
    expect(await serverRowsFor(page, destination)).toBe(1);
  });
});

test.describe("network failure after a refused alias", () => {
  test.use({ allowedConsoleErrors: /^(Failed to load resource\b.*|htmx:(sendError|afterRequest)\b.*)$/ });

  test("a failed send clears the stale invalid alias and describes Shorten with the error", async ({ page }, info) => {
    await page.goto("/");
    await field(page).fill(uniqueUrl(info));
    await aliasField(page).fill("links");
    await shorten(page).click();
    await expect(aliasField(page)).toHaveAttribute("aria-invalid", "true");
    // WebKit runs a swapped-in autofocus again at its next rendering update,
    // even after focus has moved. Let the error paint first, as a person sees
    // it, or that update can pull focus back from Shorten to the alias.
    await frames(page);

    await page.route("**/links", (route) =>
      route.request().method() === "POST" ? route.abort() : route.fallback());
    await aliasField(page).fill(uniqueAlias(info));
    await aliasField(page).press("Enter");
    await expect(formError(page)).toContainText("Could not reach Tuck");
    await expect(aliasField(page)).not.toHaveAttribute("aria-invalid", /.*/);
    await expect(aliasField(page)).not.toHaveAttribute("aria-describedby", /.*/);
    await expect(field(page)).not.toHaveAttribute("aria-invalid", /.*/);
    await expect(shorten(page)).toBeFocused();
    await expect(shorten(page)).toHaveAccessibleDescription(/Could not reach Tuck/);
  });
});
