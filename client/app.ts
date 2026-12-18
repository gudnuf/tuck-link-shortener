// Client enhancement for Tuck. The server renders every state; this file tunes
// htmx and adds the pending control, copy, the success hand-off and refresh.
interface Rule { code: string; swap: boolean; error?: boolean }
declare const htmx: {
  config: { responseHandling: Rule[] };
  ajax(verb: string, path: string, ctx: { target: string; swap: string }): Promise<void>;
};
type HxEvent = CustomEvent<{ elt: HTMLElement; target: HTMLElement; xhr?: XMLHttpRequest }>;

// 422 (invalid) and 409 (taken or reserved) carry the re-rendered form, so they
// must swap. They are marked non-errors because htmx logs error responses to
// the console, and the E2E suite fails on any console error. These rules go
// before the defaults because htmx uses the first matching rule.
htmx.config.responseHandling = [
  { code: "422", swap: true, error: false },
  { code: "409", swap: true, error: false },
  ...htmx.config.responseHandling,
];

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

// Pending control. htmx disables the button (hx-disabled-elt); this adds the
// label and aria-busy. afterRequest fires on success, 4xx and network failure.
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
// No response arrived, so there is no server markup: show the form's own message.
on("htmx:sendError", (d) => {
  const err = d.elt.id === "create-form" ? $("#form-error", d.elt) : null;
  if (!err) return;
  err.innerHTML = icon("M8 1.5l7 13H1z M8 6v4 M8 11.5v1.5", 1.5);
  err.append(err.dataset.networkError ?? "");
  d.elt.dataset.state = "error";
});

// Counts by row, so a swap can tick the ones that changed. --dur-base is 0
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

// Copy. Without a secure context (a phone on a LAN address) the clipboard API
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

// Refresh counts when the user returns. Skipped while focus is in the list (the
// swap would drop it) or a create is in flight (its own swap is coming).
const refresh = () => {
  if (document.visibilityState !== "visible" || $("#create-form")?.dataset.state === "pending") return;
  if (!$("#links")?.contains(document.activeElement)) void htmx.ajax("GET", "/links", { target: "#links", swap: "outerHTML" });
};
document.addEventListener("visibilitychange", refresh);
addEventListener("pageshow", (e) => e.persisted && refresh());
