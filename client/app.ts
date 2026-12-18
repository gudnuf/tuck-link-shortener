// Client enhancement for Tuck. The server renders every state; this file only
// tunes htmx and (in Lane C) adds copy, refresh and focus hand-off.

interface ResponseHandlingRule {
  code: string;
  swap: boolean;
  error?: boolean;
}

interface Htmx {
  config: { responseHandling: ResponseHandlingRule[] };
}

declare const htmx: Htmx;

// 422 (invalid) and 409 (taken or reserved) carry the re-rendered form, so they
// must swap. They are marked non-errors because htmx logs error responses to
// the console, and the E2E suite fails on any console error. These rules go
// before the defaults because htmx uses the first matching rule.
htmx.config.responseHandling = [
  { code: "422", swap: true, error: false },
  { code: "409", swap: true, error: false },
  ...htmx.config.responseHandling,
];
