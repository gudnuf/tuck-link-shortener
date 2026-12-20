// Client enhancement for Tuck. The server renders every state; this file tunes
// htmx and adds the pending control, copy, share, sharing and copying the
// ticket's QR image, the list update and the theme toggle.

interface ResponseRule { code: string; swap: boolean; error?: boolean }
declare const htmx: {
  config: {
    responseHandling: ResponseRule[];
    timeout: number;
    includeIndicatorStyles: boolean;
    allowEval: boolean;
    allowScriptTags: boolean;
    attributesToSettle: string[];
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
const FORM_STATUSES = [422, 409, 503];
htmx.config.responseHandling = [
  ...FORM_STATUSES.map((code) => ({ code: String(code), swap: true, error: false })),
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
// A swap copies these from the old element to its replacement; a style
// attribute (a browser can put one on a filled input) is refused by the CSP,
// which allows no style attributes, and logs an error.
htmx.config.attributesToSettle = ["class"];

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

// A success navigates to the ticket (HX-Redirect), so the form stays pending
// until the page goes. Only a response that swaps nothing (network failure,
// timeout, abort, an error status) restores it here.
let idleLabel = "";
const setPending = (form: HTMLElement, busy: boolean) => {
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]");
  if (!button || (!busy && form.dataset.state !== "pending")) return;
  if (busy) idleLabel = button.textContent ?? "";
  button.textContent = (busy ? button.dataset.pendingLabel : idleLabel) ?? "";
  button.disabled = busy;
  // A 422 or 409 swaps in the values sent, so an edit made meanwhile would be
  // lost. readOnly, unlike disabled, still lets htmx send the field.
  for (const input of form.querySelectorAll("input")) input.readOnly = busy;
  form.ariaBusy = busy ? "true" : null;
  if (busy) form.dataset.state = "pending"; else delete form.dataset.state;
};
// A create also makes any list update still in flight stale (see update).
let generation = 0, outstanding = 0;
on("htmx:beforeRequest", (d) => { generation++; setPending(d.elt, true); });
let created = false;
on("htmx:afterRequest", (d) => {
  if (d.xhr.getResponseHeader("HX-Redirect")) created = true;
  else if (!d.successful) setPending(d.elt, false);
});
// Back can restore this page as it was left: pending, and after a create with
// the sent URL still typed. A half-typed URL from before All links stays.
addEventListener("pageshow", (e) => {
  const form = $("#create-form");
  if (!e.persisted || !form) return;
  setPending(form, false);
  if (created) (form as HTMLFormElement).reset();
  created = false;
});
// Only Tuck's own form fragment may replace the form. Any other 422, 409 or
// 503 (the outer handler's plain text, a proxy's HTML page) is an error.
on("htmx:beforeSwap", (d) => {
  if (FORM_STATUSES.includes(d.xhr.status) && !d.xhr.responseText.startsWith('<form id="create-form"')) {
    d.shouldSwap = false;
    d.isError = true;
  }
});
// No form markup came back: show the form's own message and give the control
// back. The input is untouched, so the user can resend it. responseError
// fires before afterRequest, so the control is restored here. No field is at
// fault, so a mark left by an earlier 409 or 422 goes and Shorten takes the
// message, as in the server's 503 form. Without a text the form's own
// network message is shown.
const showError = (d: HxDetail, message?: string) => {
  const err = $("#form-error", d.elt);
  if (!err) return;
  const text = message ?? err.dataset.networkError ?? "";
  setPending(d.elt, false);
  for (const input of d.elt.querySelectorAll("input")) {
    input.removeAttribute("aria-invalid");
    input.removeAttribute("aria-describedby");
  }
  const button = $("button[type=submit]", d.elt);
  button?.setAttribute("aria-describedby", "form-error");
  button?.focus();
  err.innerHTML = icon("M8 1.5l7 13H1z M8 6v4 M8 11.5v1.5", 1.5);
  err.append(text);
  announce(text);
  d.elt.dataset.state = "error";
};
for (const type of ["htmx:sendError", "htmx:timeout"]) {
  on(type, (d) => showError(d));
}
on("htmx:responseError", (d) => showError(d, "Tuck could not save that link. Try again."));

// Without a secure context (a phone on a LAN address) the clipboard API
// is missing or throws, so select the visible URL for a manual copy instead.
// Only the icon changes, so "Copy link" keeps its words.
const swapIcon = (button: Element, d: string, w: number) =>
  button.querySelector(".icon")?.replaceWith(document.createRange().createContextualFragment(icon(d, w)));
document.addEventListener("click", async (e) => {
  const button = (e.target as Element).closest<HTMLButtonElement>(".copy[data-copy]");
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copy ?? "");
    button.dataset.state = "copied";
    swapIcon(button, "M3 8.5l3 3 7-7", 2);
    announce("Copied");
    setTimeout(() => {
      delete button.dataset.state;
      swapIcon(button, "M5.5 5.5h8v8h-8z M10.5 5.5v-3h-8v8h3", 1.5);
    }, 1600);
  } catch {
    const text = $("[data-short-url]", button.closest(".link, .ticket") ?? document);
    if (text) getSelection()?.selectAllChildren(text);
    announce("Link selected. Copy it with your device's copy command.");
  }
});

// Share, the save menu (Print needs the script) and Copy image are hidden
// until these flags say they can work.
const shareData = (url: string) => ({ title: "Tuck link", url });
const root = document.documentElement;
if (typeof navigator.share === "function" && navigator.canShare?.(shareData(location.href)))
  root.dataset.canShare = "";
root.dataset.canPrint = "";
if (typeof ClipboardItem === "function" && ClipboardItem.supports?.("image/png"))
  root.dataset.canCopyImage = "";
// An AbortError is the user closing the share sheet, which needs no message.
const shared = (p: Promise<void>) => p.catch((err: Error) =>
  err.name === "AbortError" || announce("Could not share. Copy the link instead.", true));
document.addEventListener("click", (e) => {
  const share = (e.target as Element).closest<HTMLElement>(".share")?.dataset.share;
  if (share) void shared(navigator.share(shareData(share)));
});

// The ticket. A just-created ticket drops ?created=1 from the address, so a
// reload or a later visit shows it without the badge.
if (new URLSearchParams(location.search).has("created")) history.replaceState(null, "", location.pathname);
// The server writes the time in UTC; show it in the reader's own.
for (const time of document.querySelectorAll("time")) {
  time.textContent = new Date(time.dateTime).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}
// Links goes back when a list (the home page or all links) was the previous
// page in this tab, so the browser keeps its scroll; otherwise it is a plain
// link to /. The referrer alone is not enough: a ticket opened in a new tab
// keeps the list as referrer but has nothing to go back to. A new tab starts
// with empty session storage, so the mark says this tab showed a list.
// Storage can be blocked, which throws; then Links is a plain link.
const listMark = (set = false) => {
  try {
    if (set) sessionStorage.setItem("tuck-list", "");
    return sessionStorage.getItem("tuck-list") !== null;
  } catch {
    return false;
  }
};
const links = $("#links");
if (links) listMark(true);
$("#back")?.addEventListener("click", (e) => {
  const from = document.referrer ? new URL(document.referrer) : null;
  if (from?.origin !== location.origin || !["/", "/links"].includes(from.pathname)) return;
  if (history.length < 2 || !listMark()) return;
  e.preventDefault();
  history.back();
});
// Save image is a download link to the server's PNG. A touch screen that can
// share a file hands it to the share sheet instead (Save Image, Photos); the
// PNG is fetched now, because a share sheet must open within the press.
const save = document.querySelector<HTMLAnchorElement>("#save-image");
if (save) {
  const png = () => fetch(save.href).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`${r.status}`))));
  const failed = () => announce("Could not save the image. Try again.", true);
  let file: File | undefined;
  const probe = new File([], save.download, { type: "image/png" });
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [probe] }))
    void png().then((b) => (file = new File([b], save.download, { type: "image/png" })), () => {});
  save.addEventListener("click", (e) => {
    if (!file) return;
    e.preventDefault();
    void shared(navigator.share({ files: [file] }));
  });
  const menu = $("#save-menu");
  $("#copy-image")?.addEventListener("click", () => {
    menu?.hidePopover();
    navigator.clipboard.write([new ClipboardItem({ "image/png": png() })])
      .then(() => announce("Image copied"), failed);
  });
  $("#print")?.addEventListener("click", () => {
    menu?.hidePopover();
    print();
  });
}

// The QR code links to the full-size SVG; with JS it opens in a modal
// instead. showModal keeps focus inside and closes on Esc; closing returns
// focus to the link. WebKit does not focus a clicked link, so close focuses
// it. A click on the backdrop targets the dialog itself, as does one on its
// padding, so the point decides. A modified click (new tab, new window,
// download) is the browser's, as without JS.
const qr = document.querySelector<HTMLDialogElement>("#qr-dialog");
const qrLink = $(".qr-link");
let pointer = false;
if (qr && qrLink) {
  qrLink.addEventListener("click", (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    qr.showModal();
  });
  // The last input before close says how the modal was dismissed: a pointer
  // (Close clicked, a click outside) or a key (Esc, Enter or Space on Close).
  qr.addEventListener("pointerdown", () => (pointer = true));
  qr.addEventListener("keydown", () => (pointer = false));
  // After a key, focus returns to the link with a ring. After a pointer it
  // returns without one: some engines (WebKit on Linux) ring it anyway, so
  // data-quiet-focus hides that ring until focus moves on.
  qr.addEventListener("close", () => {
    if (!pointer) {
      qrLink.focus({ focusVisible: true });
      return;
    }
    qrLink.setAttribute("data-quiet-focus", "");
    qrLink.addEventListener("blur", () => qrLink.removeAttribute("data-quiet-focus"), { once: true });
    qrLink.focus({ focusVisible: false });
  });
  qr.addEventListener("click", (e) => {
    if (e.target !== qr) return;
    const box = qr.getBoundingClientRect();
    const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    if (!inside) qr.close();
  });
}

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
    // Each page updates from its own list: the home page's five, or all links.
    const from = document.querySelector<HTMLAnchorElement>("#refresh")?.href ?? "/";
    const res = await fetch(from, { headers: { "HX-Request": "true" }, signal: AbortSignal.timeout(2 * POLL) });
    const page = res.ok ? new DOMParser().parseFromString(await res.text(), "text/html") : null;
    const fresh = page && $("#links", page);
    if (mine !== generation) return undefined;
    if (!fresh || !links) return null;
    const rows = [...fresh.querySelectorAll<HTMLElement>(".link")];
    const body = $("tbody", links);
    let added = 0;
    if (!body) {
      // No table yet (empty or unavailable): the fresh table or message takes
      // the note's place, and the heading and Refresh (which may hold focus) stay.
      const next = $("table, .empty", fresh), old = $(".empty, .unavailable", links);
      if (next) old?.replaceWith(next);
      added = rows.length;
    } else {
      let prev: HTMLElement | null = null;
      for (const row of rows) {
        const have = $(`#${row.id}`, links);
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
      // On the home page a new link pushes the oldest past the five shown. A
      // row holding focus or the selection stays until a later update, so
      // neither is lost.
      const keep = new Set(rows.map((row) => row.id));
      const sel = getSelection();
      const held = [document.activeElement, sel?.anchorNode, sel?.focusNode];
      for (const old of body.querySelectorAll<HTMLElement>(".link"))
        if (!keep.has(old.id) && !held.some((node) => node && old.contains(node))) old.remove();
    }
    links.dataset.state = fresh.dataset.state;
    return added;
  } catch {
    // The counts shown are still true as of the last update.
    return mine === generation ? null : undefined;
  } finally {
    outstanding--;
  }
};
// Only a page with the list polls it: the 404 page never downloads it.
if (links) {
  const updateIfVisible = () => { if (document.visibilityState === "visible") void update(true); };
  setInterval(updateIfVisible, POLL);
  document.addEventListener("visibilitychange", updateIfVisible);
  addEventListener("pageshow", (e) => e.persisted && updateIfVisible());
  // Refresh is a link to its own page so it reloads without JS; with JS it updates in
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
