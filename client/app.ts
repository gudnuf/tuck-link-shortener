// Client enhancement for Tuck. The server renders every state; this file tunes
// htmx and adds the pending control, copy, the success hand-off and refresh.
interface Rule { code: string; swap: boolean; error?: boolean }
declare const htmx: {
  config: { responseHandling: Rule[]; timeout: number };
};
type HxEvent = CustomEvent<{ elt: HTMLElement; target: HTMLElement; xhr?: XMLHttpRequest }>;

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
htmx.config.timeout = 10000;

const $ = (sel: string, root: ParentNode = document) => root.querySelector<HTMLElement>(sel);
const on = (type: string, fn: (d: HxEvent["detail"]) => void) =>
  document.addEventListener(type, (e) => fn((e as HxEvent).detail));
const icon = (d: string, w: number) => `<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 16 16"><path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}"/></svg>`;
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// Clearing first makes a repeated message a change, so screen readers say it again.
const announce = (text: string) => {
  const region = $("#announce");
  if (region) { region.textContent = ""; requestAnimationFrame(() => (region.textContent = text)); }
};

// htmx already disables the button (hx-disabled-elt). afterRequest fires on
// every outcome (success, 4xx, 503, network failure, timeout), so it restores.
let idleLabel = "";
const setPending = (form: HTMLElement, busy: boolean) => {
  const button = form.id === "create-form" ? $("button[type=submit]", form) : null;
  if (!button || (!busy && form.dataset.state !== "pending")) return;
  if (busy) idleLabel = button.textContent ?? "";
  button.textContent = (busy ? button.dataset.pendingLabel : idleLabel) ?? "";
  if (busy) form.setAttribute("aria-busy", "true"); else form.removeAttribute("aria-busy");
  if (busy) form.dataset.state = "pending"; else delete form.dataset.state;
};
on("htmx:beforeRequest", (d) => setPending(d.elt, true));
on("htmx:afterRequest", (d) => setPending(d.elt, false));
// No response arrived, so there is no server markup: show the form's own
// message. The input is untouched, so the user can resend it.
const showNetworkError = (d: HxEvent["detail"]) => {
  const err = d.elt.id === "create-form" ? $("#form-error", d.elt) : null;
  if (!err) return;
  err.innerHTML = icon("M8 1.5l7 13H1z M8 6v4 M8 11.5v1.5", 1.5);
  err.append(err.dataset.networkError ?? "");
  d.elt.dataset.state = "error";
};
on("htmx:sendError", showNetworkError);
on("htmx:timeout", showNetworkError);

// Counts are kept by row id, so a swap can tick the ones that changed. --dur-base is 0
// under prefers-reduced-motion, which skips the tick too.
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

// Success hand-off (201 = create): focus the new row's Copy so copying is one key.
on("htmx:afterSettle", (d) => {
  if (d.target.id !== "links") return;
  tickCounts();
  const copy = d.xhr?.status === 201 ? $('#links .link[data-state="just-created"] .copy') : null;
  if (!copy) return;
  copy.focus({ preventScroll: true }), copy.scrollIntoView({ block: "nearest" }), announce("Short link created");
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

// Refresh counts when the user returns, e.g. from a tab opened with Open. Only
// the count text changes, so focus, selection and scroll stay put even when
// focus is still on that Open link. New rows from other tabs wait for a reload.
const refresh = async () => {
  if (document.visibilityState !== "visible" || $("#create-form")?.dataset.state === "pending") return;
  try {
    const res = await fetch("/links", { headers: { "HX-Request": "true" } });
    if (!res.ok) return;
    const fresh = new DOMParser().parseFromString(await res.text(), "text/html");
    fresh.querySelectorAll<HTMLElement>(".link").forEach((row) => {
      const cell = $(`#${row.id} [data-count]`), value = $("[data-count]", row)?.textContent;
      if (cell && value != null && cell.textContent !== value) cell.textContent = value;
    });
    tickCounts();
  } catch {
    // Offline on return: the counts shown are still true as of the last load.
  }
};
document.addEventListener("visibilitychange", refresh);
addEventListener("pageshow", (e) => e.persisted && refresh());

// Theme. No class means "follow the system"; a click makes an explicit choice
// that the cookie carries, so the server can set the class before first paint.
const root = document.documentElement, toggle = $("#theme-toggle");
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const isDark = () => root.classList.contains("theme-dark") || (!root.classList.contains("theme-light") && systemDark.matches);
const syncToggle = () => {
  toggle?.setAttribute("aria-pressed", String(isDark()));
  toggle?.setAttribute("aria-label", `Switch to ${isDark() ? "light" : "dark"} theme`);
};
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
