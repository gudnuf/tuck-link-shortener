// Client enhancement for Tuck. The server renders every state; this file tunes
// htmx and adds the pending control, copy, the success hand-off and refresh.
// One entry of htmx.config.responseHandling: which status codes swap, and
// whether htmx treats them as errors.
interface ResponseRule { code: string; swap: boolean; error?: boolean }
declare const htmx: {
  config: { responseHandling: ResponseRule[]; timeout: number };
};
type HxEvent = CustomEvent<{ elt: HTMLElement; target: HTMLElement; xhr?: XMLHttpRequest; successful?: boolean }>;

// 422 (invalid), 409 (taken or reserved) and 503 (no free code, try again)
// carry the re-rendered form, so they must swap. They are marked non-errors
// because htmx logs error responses to the console, and the E2E suite fails on
// any console error. They go first because htmx uses the first matching rule.
htmx.config.responseHandling = [
  { code: "422", swap: true, error: false },
  { code: "409", swap: true, error: false },
  { code: "503", swap: true, error: false },
  ...htmx.config.responseHandling,
];
// htmx has no timeout by default, so a hung request would leave "Shortening…"
// up forever. There is no retry: a POST that succeeded slowly would duplicate.
htmx.config.timeout = 10_000;

const $ = (sel: string, root: ParentNode = document) => root.querySelector<HTMLElement>(sel);
const on = (type: string, fn: (d: HxEvent["detail"]) => void) =>
  document.addEventListener(type, (e) => fn((e as HxEvent).detail));
const icon = (d: string, w: number) => `<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 16 16"><path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}"/></svg>`;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// Clearing first makes a repeated message a change, so screen readers say it again.
// A failure is also shown: data-state="error" turns the region into a toast.
const announce = (text: string, failed = false) => {
  const region = $("#announce");
  if (!region) return;
  if (failed) region.dataset.state = "error"; else delete region.dataset.state;
  region.textContent = ""; requestAnimationFrame(() => (region.textContent = text));
};

// A successful response always swaps in a fresh form, but the 201 swap waits
// for a View Transition, and htmx lifts hx-sync as soon as the response is in.
// So the old form stays pending, its button disabled (setting it first means
// htmx leaves it alone), until it is replaced. Only a response that swaps
// nothing (network failure, timeout, abort, an error status) restores it here.
let idleLabel = "";
const setPending = (form: HTMLElement, busy: boolean) => {
  const button = form.id === "create-form" ? $("button[type=submit]", form) : null;
  if (!(button instanceof HTMLButtonElement) || (!busy && form.dataset.state !== "pending")) return;
  if (busy) idleLabel = button.textContent ?? "";
  button.textContent = (busy ? button.dataset.pendingLabel : idleLabel) ?? "";
  button.disabled = busy;
  if (busy) form.setAttribute("aria-busy", "true"); else form.removeAttribute("aria-busy");
  if (busy) form.dataset.state = "pending"; else delete form.dataset.state;
};
on("htmx:beforeRequest", (d) => setPending(d.elt, true));
on("htmx:afterRequest", (d) => d.successful || setPending(d.elt, false));
// No response arrived, so there is no server markup: show the form's own
// message. The input is untouched, so the user can resend it.
const showNetworkError = (d: HxEvent["detail"]) => {
  const err = d.elt.id === "create-form" ? $("#form-error", d.elt) : null;
  if (!err) return;
  err.innerHTML = icon("M8 1.5l7 13H1z M8 6v4 M8 11.5v1.5", 1.5);
  err.append(err.dataset.networkError ?? "");
  announce(err.dataset.networkError ?? "");
  d.elt.dataset.state = "error";
};
on("htmx:sendError", showNetworkError);
on("htmx:timeout", showNetworkError);

// Counts are kept by row id, so a swap can tick the ones that changed.
// --dur-base is 0 under prefers-reduced-motion, which skips the tick too.
let counts = new Map<string, string>();
const tickCounts = () => {
  const ms = parseFloat(css("--dur-base")), seen = new Map<string, string>();
  document.querySelectorAll<HTMLElement>("#links .link").forEach((row) => {
    const cell = $("[data-count]", row), value = cell?.textContent ?? "", before = counts.get(row.id);
    if (cell && ms > 0 && before !== undefined && before !== value)
      cell.animate([{ color: css("--accent"), transform: "translateY(-3px)" }, {}], { duration: ms * 2, easing: css("--ease-out") });
    seen.set(row.id, value);
  });
  counts = seen;
};
tickCounts();

// The create hand-off is declarative: the new row's Copy carries autofocus,
// which htmx focuses after the swap, and "Short link created" arrives out of
// band. Only the count tick is left to do here.
on("htmx:afterSettle", (d) => {
  if (d.target.id === "links") tickCounts();
});

// Without a secure context (a phone on a LAN address) the clipboard API
// is missing or throws, so select the visible URL for a manual copy instead.
document.addEventListener("click", async (e) => {
  const button = (e.target as Element).closest<HTMLButtonElement>(".copy[data-copy]");
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copy ?? "");
    button.dataset.state = "copied";
    button.innerHTML = icon("M3 8.5l3 3 7-7", 2) + "Copied";
    announce("Copied");
    setTimeout(() => { delete button.dataset.state; button.textContent = "Copy"; }, 1600);
  } catch {
    const text = $("[data-short-url]", button.closest(".link") ?? document);
    if (text) getSelection()?.selectAllChildren(text);
    announce("Link selected. Copy it with your device's copy command.");
  }
});

// One update for the Refresh button, the 15 s poll and returning to the tab.
// Counts change in place and rows the page lacks go on top, so focus, scroll
// and selection stay put (Open keeps focus while its tab is away). Returns the
// number of new rows, or null when the request failed.
let updating = false;
const update = async (): Promise<number | null> => {
  // A create is about to swap the list itself; an update already running will do.
  if (updating || $("#create-form")?.dataset.state === "pending") return 0;
  // Offline, a fetch would only fail and log a console error.
  if (!navigator.onLine) return null;
  updating = true;
  try {
    const res = await fetch("/links", { headers: { "HX-Request": "true" } });
    if (!res.ok) return null;
    const fresh = $("#links", new DOMParser().parseFromString(await res.text(), "text/html"));
    const list = $("#links"), body = list && $("tbody", list);
    if (!fresh || !list) return null;
    // A row is "just created" only until the list next updates.
    list.querySelectorAll<HTMLElement>(".link[data-state]").forEach((row) => delete row.dataset.state);
    const rows = [...fresh.querySelectorAll<HTMLElement>(".link")];
    if (!body) {
      // The empty state has no table to add to, so the first rows replace it.
      const refocus = document.activeElement?.id === "refresh";
      if (rows.length) list.replaceWith(fresh);
      if (refocus) $("#refresh")?.focus();
      tickCounts();
      return rows.length;
    }
    const added = rows.filter((row) => {
      const cell = $(`#${row.id} [data-count]`), value = $("[data-count]", row)?.textContent;
      if (cell && value != null && cell.textContent !== value) cell.textContent = value;
      return !document.getElementById(row.id);
    });
    body.prepend(...added);
    tickCounts();
    return added.length;
  } catch {
    return null; // Offline: the counts shown are still true as of the last update.
  } finally {
    updating = false;
  }
};
const updateIfVisible = () => { if (document.visibilityState === "visible") void update(); };
setInterval(updateIfVisible, 15_000);
document.addEventListener("visibilitychange", updateIfVisible);
addEventListener("pageshow", (e) => e.persisted && updateIfVisible());
// Refresh is a link to / so it reloads without JS; with JS it updates in place.
// Only a press is announced: poll ticks stay quiet.
document.addEventListener("click", async (e) => {
  if (!(e.target as Element).closest("#refresh")) return;
  e.preventDefault();
  const added = await update();
  if (added === null) announce("Could not refresh. Check your connection and try again.", true);
  else announce(added ? `${added} new link${added === 1 ? "" : "s"}` : "List updated");
});

// Theme. No class means "follow the system"; a click makes an explicit choice
// that the cookie carries, so the server can set the class before first paint.
const root = document.documentElement, toggle = $("#theme-toggle");
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const isDark = () => root.classList.contains("theme-dark") || (!root.classList.contains("theme-light") && systemDark.matches);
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
