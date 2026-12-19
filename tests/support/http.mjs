// Small HTTP helpers for the integration suite. Requests never follow
// redirects, and every response's content type is recorded so the suite can
// assert that no route ever answers JSON.
export const seenContentTypes = [];

export function client(origin) {
  async function request(path, init = {}) {
    const res = await fetch(origin + path, { redirect: "manual", ...init });
    const body = await res.text();
    seenContentTypes.push(`${init.method ?? "GET"} ${path} -> ${res.headers.get("content-type")}`);
    return { status: res.status, headers: res.headers, body };
  }

  // Same-origin form POST. A header set to "" is left out entirely.
  function post(fields, extra = {}) {
    const all = { "content-type": "application/x-www-form-urlencoded", origin, ...extra };
    const headers = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== ""));
    return request("/links", {
      method: "POST",
      headers,
      body: new URLSearchParams({ url: "", alias: "", ...fields }).toString(),
    });
  }

  // Create without htmx; returns the code from `303 /links/<code>?created=1`.
  async function create(url, alias = "") {
    const res = await post({ url, alias });
    if (res.status !== 303) {
      throw new Error(`create ${JSON.stringify(url)} expected 303, got ${res.status}: ${res.body.slice(0, 300)}`);
    }
    const loc = new URL(res.headers.get("location"), origin);
    const code = loc.pathname.match(/^\/links\/([a-z0-9-]+)$/)?.[1];
    if (!code || loc.search !== "?created=1") {
      throw new Error(`create redirected to ${res.headers.get("location")}`);
    }
    return code;
  }

  // Rows of the all-links page, in page order: { id, short, count, html }.
  async function rows() {
    const res = await request("/links");
    if (res.status !== 200) throw new Error(`GET /links returned ${res.status}`);
    return parseRows(res.body);
  }

  async function row(code) {
    return (await rows()).find((r) => r.short === `${origin}/${code}`);
  }

  return { request, post, create, rows, row };
}

export function parseRows(html) {
  const out = [];
  const re = /<tr\b[^>]*\bid="link-(\d+)"[^>]*>([\s\S]*?)<\/tr>/g;
  for (const m of html.matchAll(re)) {
    // The text of the short link: scheme, host and code sit in their own spans.
    const short = m[2].match(/data-short-url[^>]*>([\s\S]*?)<\/code>/);
    const count = m[2].match(/data-count[^>]*>\s*(\d+)\s*</);
    out.push({
      id: Number(m[1]),
      short: short ? short[1].replace(/<[^>]*>/g, "").trim() : null,
      count: count ? Number(count[1]) : null,
      html: m[0],
    });
  }
  return out;
}

// The escaping html.escape(quote=True) applies to attribute values.
export function escapeHtml(s) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}
