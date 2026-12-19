// Client enhancement for Tuck. The server renders every state; this file tunes
// htmx and adds the pending control, copy, share, the QR code, the list update
// and the theme toggle.
import { generate } from "lean-qr/nano";
import { toSvg } from "lean-qr/extras/svg";

interface ResponseRule { code: string; swap: boolean; error?: boolean }
declare const htmx: {
  config: {
    responseHandling: ResponseRule[];
    timeout: number;
    includeIndicatorStyles: boolean;
    allowEval: boolean;
    allowScriptTags: boolean;
  };
};
interface HxDetail {
  elt: HTMLElement;
  successful?: boolean;
  xhr: XMLHttpRequest;
  shouldSwap: boolean;
  isError: boolean;
}

// 422 (invalid), 409 (taken or reserved) and 503 (no free code, try again)
// carry the re-rendered form, so they must swap. They are marked non-errors
// because htmx logs error responses to the console, and the E2E suite fails on
// any console error. They go first because htmx uses the first matching rule.
htmx.config.responseHandling = [
  ...["422", "409", "503"].map((code) => ({ code, swap: true, error: false })),
  ...htmx.config.responseHandling,
];
// htmx has no timeout by default, so a hung request would leave "Shortening…"
// up forever. There is no retry: a POST that succeeded slowly would duplicate.
htmx.config.timeout = 10_000;
// htmx would inject an inline <style> for indicators, which the CSP blocks and
// Tuck does not use (the pending control is its own).
htmx.config.includeIndicatorStyles = false;
// Tuck uses no hx-on handlers or response scripts. Turning both off keeps a
// missed escape in a fragment from running code (the CSP is the second wall).
htmx.config.allowEval = false;
htmx.config.allowScriptTags = false;

const $ = (sel: string, root: ParentNode = document) => root.querySelector<HTMLElement>(sel);
const on = (type: string, fn: (d: HxDetail) => void) =>
  document.addEventListener(type, (e) => fn((e as CustomEvent<HxDetail>).detail));
const icon = (d: string, w: number) =>
  `<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 16 16">` +
  `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}"` +
  ` stroke-linecap="round" stroke-linejoin="round"/></svg>`;
// Clearing first makes a repeated message a change, so screen readers say it again.
// A failure is also shown: data-state="error" turns the region into a toast,
// which a timer takes down after 6 s. Failures never animate (PLAN.md §3).
// The state is set with the text: WebKit kept an empty toast hidden when the
// text arrived a frame after the state.
let toastTimer: ReturnType<typeof setTimeout> | undefined;
const announce = (text: string, failed = false) => {
  const region = $("#announce")!;
  clearTimeout(toastTimer);
  delete region.dataset.state;
  region.textContent = "";
  requestAnimationFrame(() => {
    region.textContent = text;
    if (failed) region.dataset.state = "error";
  });
  if (failed) toastTimer = setTimeout(() => delete region.dataset.state, 6_000);
};

// A successful response always swaps in a fresh form, but the 201 swap waits
// for a View Transition, and htmx lifts hx-sync as soon as the response is in.
// So the old form stays pending, its button disabled (setting it first means
// htmx leaves it alone), until it is replaced. Only a response that swaps
// nothing (network failure, timeout, abort, an error status) restores it here.
let idleLabel = "";
const setPending = (form: HTMLElement, busy: boolean) => {
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]");
  if (!button || (!busy && form.dataset.state !== "pending")) return;
  if (busy) idleLabel = button.textContent ?? "";
  button.textContent = (busy ? button.dataset.pendingLabel : idleLabel) ?? "";
  button.disabled = busy;
  form.ariaBusy = busy ? "true" : null;
  if (busy) form.dataset.state = "pending"; else delete form.dataset.state;
};
// A create also makes any list update still in flight stale (see update).
let generation = 0, outstanding = 0;
on("htmx:beforeRequest", (d) => { generation++; setPending(d.elt, true); });
on("htmx:afterRequest", (d) => d.successful || setPending(d.elt, false));
// Hinge the stem and tip along the two diagonal edges of the favicon.
// Only the list swap confirms a save. The form also swaps on errors.
on("htmx:afterSwap", ({ elt, xhr }) => {
  if (elt.id !== "links" || xhr.status !== 201 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const timing = { delay: 280, duration: 640, easing: "ease-in-out" };
  $(".mark .stem")?.animate({
    transform: ["rotate3d(20,-9,0,0deg)", "rotate3d(20,-9,0,118deg)", "rotate3d(20,-9,0,0deg)"],
  }, timing);
  $(".mark .corner")?.animate({
    transform: ["rotate3d(4,-3,0,0deg)", "rotate3d(4,-3,0,178deg)", "rotate3d(4,-3,0,0deg)"],
  }, { ...timing, delay: 380 });
  $(".mark")?.animate({
    transform: ["none", "scale(1.32) rotate(-10deg)", "scale(1.1, .88)", "none"],
  }, timing);
});
// A 503 carrying the re-rendered form says so with HX-Retarget. Any other 503
// (the outer handler's plain text) must not replace the list.
// A row is "just created" only until the list next updates or the form shows
// an error, so the highlight never sits beside a failure. Its Copy loses the
// accent at once: a change nobody asked for never animates.
const clearCreated = () =>
  document.querySelectorAll<HTMLElement>(".link[data-state]").forEach((row) => {
    const copy = $(".copy", row);
    copy?.style.setProperty("transition", "none");
    delete row.dataset.state;
    if (copy) void getComputedStyle(copy).backgroundColor;
    copy?.style.removeProperty("transition");
  });
on("htmx:afterSwap", () => { if ($("#create-form")?.dataset.state === "error") clearCreated(); });
on("htmx:beforeSwap", (d) => {
  if (d.xhr.status === 503 && d.xhr.getResponseHeader("HX-Retarget") !== "#create-form") {
    d.shouldSwap = false;
    d.isError = true;
  }
});
// No form markup came back: show the form's own message and give the control
// back. The input is untouched, so the user can resend it. responseError
// fires before afterRequest, so the control is restored here. No field is at
// fault, so a mark left by an earlier 409 or 422 goes and Shorten takes the
// message, as in the server's 503 form.
const showError = (d: HxDetail, text: string) => {
  const err = $("#form-error", d.elt);
  if (!err) return;
  setPending(d.elt, false);
  for (const input of d.elt.querySelectorAll("input")) input.removeAttribute("aria-invalid");
  $("#url", d.elt)?.removeAttribute("aria-describedby");
  $("#alias", d.elt)?.setAttribute("aria-describedby", "alias-hint");
  const button = $("button[type=submit]", d.elt);
  button?.setAttribute("aria-describedby", "form-error");
  button?.focus();
  err.innerHTML = icon("M8 1.5l7 13H1z M8 6v4 M8 11.5v1.5", 1.5);
  err.append(text);
  announce(text);
  d.elt.dataset.state = "error";
  clearCreated();
};
for (const type of ["htmx:sendError", "htmx:timeout"]) {
  on(type, (d) => showError(d, $("#form-error", d.elt)?.dataset.networkError ?? ""));
}
on("htmx:responseError", (d) => showError(d, "Tuck could not save that link. Try again."));

// Without a secure context (a phone on a LAN address) the clipboard API
// is missing or throws, so select the visible URL for a manual copy instead.
document.addEventListener("click", async (e) => {
  const button = (e.target as Element).closest<HTMLButtonElement>(".copy[data-copy]");
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copy ?? "");
    button.dataset.state = "copied";
    button.innerHTML = icon("M3 8.5l3 3 7-7", 2);
    announce("Copied");
    setTimeout(() => {
      delete button.dataset.state;
      button.innerHTML = icon("M5.5 5.5h8v8h-8z M10.5 5.5v-3h-8v8h3", 1.5);
    }, 1600);
  } catch {
    const text = $("[data-short-url]", button.closest(".link, .unavailable") ?? document);
    if (text) getSelection()?.selectAllChildren(text);
    announce("Link selected. Copy it with your device's copy command.");
  }
});

// Share and the QR code are hidden until these flags say they can work.
const shareData = (url: string) => ({ title: "Tuck link", url });
const root = document.documentElement;
if (typeof navigator.share === "function" && navigator.canShare?.(shareData(location.href)))
  root.dataset.canShare = "";
root.dataset.canQr = "";
document.addEventListener("click", (e) => {
  const target = e.target as Element;
  const share = target.closest<HTMLElement>(".share")?.dataset.share;
  // An AbortError is the user closing the share sheet, which needs no message.
  if (share) navigator.share(shareData(share)).catch((err: Error) =>
    err.name === "AbortError" || announce("Could not share. Copy the link instead.", true));
  const url = target.closest<HTMLElement>(".qr-open")?.dataset.qr;
  const dialog = document.querySelector<HTMLDialogElement>("#qr");
  if (!url || !dialog) return;
  // Black on white in both themes, with lean-qr's default 4-module quiet zone:
  // phone cameras read an inverted or borderless code poorly.
  toSvg(generate(url), dialog.querySelector<SVGElement>("#qr-code")!, { on: "black", off: "white" })
    .setAttribute("aria-label", `QR code for ${url}`);
  $("#qr-url", dialog)!.textContent = url;
  // A modal dialog closes on Esc and returns focus to this button by itself.
  dialog.showModal();
  // WebKit rings the focused Close, and on Linux the opener focus returns to,
  // even when a pointer opened the dialog (detail 0 is a keyboard click); it
  // drops the ring only on a fresh focus.
  const quiet = (el: HTMLElement | null) => { el?.blur(); el?.focus({ focusVisible: false }); };
  if (e.detail) {
    quiet($("button", dialog));
    const opener = target.closest<HTMLElement>(".qr-open");
    dialog.addEventListener("close", () => quiet(opener), { once: true });
  }
});

// One update for the Refresh button, the 15 s poll and returning to the tab.
// Counts change in place without motion (PLAN.md §3) and missing rows are
// inserted where the server lists them, so focus, scroll and selection stay
// put; hx-trigger="every 15s" with a swap would replace the rows and lose all
// three. Returns the number of new rows, null when the request failed, or
// undefined when it was skipped or overtaken by a newer update or a create:
// an older response must never move a count back. An automatic update waits
// out one in flight instead of overtaking it, or a server slower than the
// poll would never land one.
// A hung update would block every automatic one, so it is abandoned after two
// polls: longer than one, so a server slower than the poll still lands one.
const POLL = 15_000;
const update = async (auto = false): Promise<number | null | undefined> => {
  // A create is about to swap the list itself.
  if ($("#create-form")?.dataset.state === "pending") return undefined;
  // Offline, a fetch would only fail and log a console error.
  if (!navigator.onLine) return null;
  if (auto && outstanding) return undefined;
  const mine = ++generation;
  outstanding++;
  try {
    const res = await fetch("/links", { headers: { "HX-Request": "true" }, signal: AbortSignal.timeout(2 * POLL) });
    const page = res.ok ? new DOMParser().parseFromString(await res.text(), "text/html") : null;
    const fresh = page && $("#links", page);
    if (mine !== generation) return undefined;
    const list = $("#links");
    if (!fresh || !list) return null;
    clearCreated();
    const rows = [...fresh.querySelectorAll<HTMLElement>(".link")];
    const body = $("tbody", list);
    let added = 0;
    if (!body) {
      // No table yet (empty or unavailable): the fresh table or message takes
      // the note's place, and the heading and Refresh (which may hold focus) stay.
      const next = $("table, .empty", fresh), old = $(".empty, .unavailable", list);
      // The link or Copy in the note may hold focus: the same control in the new
      // row (same aria-label) takes it, or else Refresh.
      const held = old?.contains(document.activeElement) ? document.activeElement : null;
      const label = held?.getAttribute("aria-label");
      if (next) old?.replaceWith(next);
      if (held) {
        const labelled = [...list.querySelectorAll<HTMLElement>("[aria-label]")];
        const same = labelled.find((el) => el.getAttribute("aria-label") === label);
        (same ?? $("#refresh", list))?.focus();
      }
      added = rows.length;
    } else {
      $(".unavailable", list)?.remove();
      let prev: HTMLElement | null = null;
      for (const row of rows) {
        const have = $(`#${row.id}`, list);
        if (have) {
          // An unchanged count is left alone, so a selection in it survives.
          const cell = $("[data-count]", have);
          const count = $("[data-count]", row)?.textContent ?? "";
          if (cell && cell.textContent !== count) cell.textContent = count;
        } else {
          if (prev) prev.after(row); else body.prepend(row);
          added++;
        }
        prev = have ?? row;
      }
    }
    list.dataset.state = fresh.dataset.state;
    return added;
  } catch {
    // The counts shown are still true as of the last update.
    return mine === generation ? null : undefined;
  } finally {
    outstanding--;
  }
};
// Only a page with the list polls it: the 404 page never downloads it.
if ($("#links")) {
  const updateIfVisible = () => { if (document.visibilityState === "visible") void update(true); };
  setInterval(updateIfVisible, POLL);
  document.addEventListener("visibilitychange", updateIfVisible);
  addEventListener("pageshow", (e) => e.persisted && updateIfVisible());
  // Refresh is a link to / so it reloads without JS; with JS it updates in
  // place. Only a press that fetched is announced: poll ticks stay quiet.
  // The arrow turns once to show the press registered, unless motion is reduced.
  document.addEventListener("click", async (e) => {
    const refresh = (e.target as Element).closest<HTMLElement>("#refresh");
    if (!refresh) return;
    e.preventDefault();
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
      $(".icon", refresh)?.animate({ rotate: ["0turn", "1turn"] }, { duration: 500, easing: "ease-out" });
    const added = await update();
    if (added === null) announce("Could not refresh. Check your connection and try again.", true);
    else if (added !== undefined)
      announce(added ? `${added} new link${added === 1 ? "" : "s"}` : "List updated");
  });
}

// Theme. No class means "follow the system"; a click makes an explicit choice
// that the cookie carries, so the server can set the class before first paint.
const toggle = $("#theme-toggle");
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const isDark = () =>
  root.classList.contains("theme-dark") ||
  (!root.classList.contains("theme-light") && systemDark.matches);
// The label stays "Dark theme"; aria-pressed alone carries the state.
const syncToggle = () => toggle?.setAttribute("aria-pressed", String(isDark()));
toggle?.addEventListener("click", () => {
  const next = isDark() ? "light" : "dark";
  root.classList.remove("theme-light", "theme-dark");
  root.classList.add(`theme-${next}`);
  document.cookie = `theme=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
  syncToggle();
});
systemDark.addEventListener("change", syncToggle);
if (toggle) toggle.hidden = false;
syncToggle();
