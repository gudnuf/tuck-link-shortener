// API and integration smoke (PLAN.md §8), plus the AI-risk guardrails that
// need a running server. One real Tuck process with its own temp state.
// Expected values are literals or come from tests/fixtures/validation.json.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { after, before, describe, test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { client, escapeHtml, parseRows, seenContentTypes } from "../support/http.mjs";
import jsQR from "jsqr";
import { decodeGrayPng } from "../support/png.mjs";
import { ROOT, removeState, startTuck } from "../support/tuck.mjs";

const fixture = JSON.parse(readFileSync(`${ROOT}/tests/fixtures/validation.json`, "utf8"));
const DEST = "https://example.com/x?q=1#f";

let tuck;
let c;

before(async () => {
  tuck = await startTuck();
  c = client(tuck.origin);
}, { timeout: 240_000 });

after(async () => {
  await tuck?.stop();
  if (tuck) removeState(tuck.stateDir);
});

// The visible text of #form-error: the icon is markup, the message is text.
function formErrorText(body) {
  const found = body.match(/<p id="form-error"[^>]*>([\s\S]*?)<\/p>/);
  assert.ok(found, "the page has #form-error");
  return found[1].replace(/<[^>]*>/g, "").trim();
}

// Every element carrying autofocus, as "tag.class".
function autofocused(body) {
  return [...body.matchAll(/<(\w+)\b([^>]*)\sautofocus[\s>]/g)].map(
    ([, tag, attrs]) => `${tag}.${attrs.match(/class="([^"]*)"/)?.[1] ?? ""}`,
  );
}

async function totalClicks() {
  return (await c.rows()).reduce((sum, r) => sum + r.count, 0);
}

describe("redirect", () => {
  test("create lands on the new link's ticket with 0 clicks, and lists it", async () => {
    const code = await c.create(DEST);
    assert.match(code, /^[a-km-np-z2-9]{6}$/);
    const page = await c.request(`/links/${code}?created=1`);
    assert.equal(page.status, 200);
    assert.match(page.body, /<span class="badge">Created<\/span>/);
    assert.match(page.body, /<dt>Clicks<\/dt><dd data-count>0<\/dd>/);
    const row = (await c.rows()).find((r) => r.short === `${tuck.origin}/${code}`);
    assert.ok(row, `row for ${code} is listed with its absolute short URL`);
    assert.equal(row.count, 0);
  });

  test("GET /<code> is a 302 with the exact Location and no-store", async () => {
    const code = await c.create("https://example.com/path?q=1&r=two#frag");
    const res = await c.request(`/${code}`);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://example.com/path?q=1&r=two#frag");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal((await c.row(code)).count, 1);
  });

  test("1 GET + 20 concurrent GETs + 1 GET leave exactly 22 clicks", async () => {
    const code = await c.create(DEST);
    assert.equal((await c.request(`/${code}`)).status, 302);
    const burst = await Promise.all(Array.from({ length: 20 }, () => c.request(`/${code}`)));
    assert.deepEqual(burst.map((r) => r.status), Array(20).fill(302));
    assert.equal((await c.request(`/${code}`)).status, 302);
    assert.equal((await c.row(code)).count, 22);
  });

  test("opening and reloading a ticket never counts", async () => {
    const code = await c.create(DEST);
    for (const path of [`/links/${code}`, `/links/${code}?created=1`, `/links/${code.toUpperCase()}/`]) {
      assert.equal((await c.request(path)).status, 200, path);
    }
    assert.equal((await c.request(`/links/${code}`, { method: "HEAD" })).status, 200);
    assert.equal((await c.row(code)).count, 0);
    const ticket = await c.request(`/links/${code}`);
    assert.match(ticket.body, /<dt>Clicks<\/dt><dd data-count>0<\/dd>/);
  });

  test("HEAD and an unknown code leave counts unchanged", async () => {
    const code = await c.create(DEST);
    const head = await c.request(`/${code}`, { method: "HEAD" });
    assert.equal(head.status, 302);
    assert.equal(head.headers.get("location"), DEST);
    assert.equal(head.body, "");
    const before = await totalClicks();
    assert.equal((await c.request("/zz9zz9")).status, 404);
    assert.equal((await c.request(`/${code}`, { method: "HEAD" })).status, 302);
    assert.equal((await c.row(code)).count, 0);
    assert.equal(await totalClicks(), before);
  });
});

describe("list", () => {
  test("rows are newest first", async () => {
    const a = await c.create("https://example.com/first");
    const b = await c.create("https://example.com/second");
    const d = await c.create("https://example.com/third");
    const shorts = (await c.rows()).map((r) => r.short);
    assert.deepEqual(shorts.slice(0, 3), [d, b, a].map((x) => `${tuck.origin}/${x}`));
  });

  test("the home page lists the five newest links and links to all of them", async () => {
    const made = [];
    for (let i = 0; i < 6; i++) made.push(await c.create(`https://example.com/recent-${i}`));
    const { body } = await c.request("/");
    const shorts = parseRows(body).map((r) => r.short);
    assert.deepEqual(shorts, made.slice(1).reverse().map((x) => `${tuck.origin}/${x}`));
    assert.match(body, /<a class="button all-links" href="\/links">All links/);
    const all = (await c.rows()).map((r) => r.short);
    assert.ok(all.includes(`${tuck.origin}/${made[0]}`));
  });

  test("GET /links without HX-Request is the page of every link", async () => {
    const made = [];
    for (let i = 0; i < 7; i++) made.push(await c.create(`https://example.com/every-${i}`));
    const res = await c.request("/links");
    assert.equal(res.status, 200);
    assert.match(res.body, /<h1 id="links-title" class="links-title">All links<\/h1>/);
    assert.match(res.body, /<a id="refresh" class="button" href="\/links"/);
    // Newest first: this test's seven links are the first seven rows.
    const shorts = parseRows(res.body).map((r) => r.short);
    assert.deepEqual(shorts.slice(0, 7), made.reverse().map((x) => `${tuck.origin}/${x}`));
    assert.ok(shorts.length >= 7);
  });

  test("GET / with HX-Request is the home page's five-row fragment", async () => {
    const res = await c.request("/", { headers: { "hx-request": "true" } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("vary") ?? "", /hx-request/i);
    assert.doesNotMatch(res.body, /<html/i);
    assert.equal(parseRows(res.body).length, 5);
  });

  test("GET /links with HX-Request is the list fragment with Vary and no-store", async () => {
    const res = await c.request("/links", { headers: { "hx-request": "true" } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /^text\/html/);
    assert.match(res.headers.get("vary") ?? "", /hx-request/i);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.match(res.body, /id="links"/);
    assert.doesNotMatch(res.body, /<html/i);
  });
});

describe("htmx create", () => {
  test("success redirects the page to the ticket with HX-Redirect", async () => {
    const res = await c.post({ url: "https://example.com/htmx", alias: "htmx-made" }, { "hx-request": "true" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("hx-redirect"), "/links/htmx-made?created=1");
    assert.equal(res.body, "");
    assert.equal((await c.request("/links/htmx-made")).status, 200);
  });

  test("422 and 409 answer the form alone, for htmx to swap in place", async () => {
    const invalid = await c.post({ url: "example.com/x" }, { "hx-request": "true" });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.headers.get("hx-retarget"), null);
    assert.match(invalid.body, /^<form id="create-form"/);
    assert.equal(formErrorText(invalid.body), "Add https:// to the start of the link.");
    await c.create("https://example.com/first-owner", "htmx-taken");
    const taken = await c.post({ url: "https://example.com/second", alias: "htmx-taken" }, { "hx-request": "true" });
    assert.equal(taken.status, 409);
    assert.match(taken.body, /^<form id="create-form"/);
    assert.equal(formErrorText(taken.body), "That alias is taken. Try another.");
  });

  test("the form swaps itself and holds no alias hint", async () => {
    const body = (await c.request("/")).body;
    assert.match(body, /<form id="create-form" class="create" action="\/links" method="post"\nhx-post="\/links" hx-swap="outerHTML settle:0ms" hx-sync="this:drop">/);
    assert.doesNotMatch(body, /alias-hint|hx-target/);
    assert.deepEqual(autofocused(body), []);
  });

  test("a ticket after a create autofocuses only its heading", async () => {
    const code = await c.create("https://example.com/focus-page");
    assert.deepEqual(autofocused((await c.request(`/links/${code}?created=1`)).body), ["h1.ticket-title"]);
    assert.deepEqual(autofocused((await c.request(`/links/${code}`)).body), []);
  });

  test("the list keeps explicit table roles, since CSS overrides its display", async () => {
    await c.create("https://example.com/roles");
    const body = (await c.request("/")).body;
    assert.match(body, /<table class="links-table" role="table">/);
    assert.equal((body.match(/<thead role="rowgroup">|<tbody role="rowgroup">/g) ?? []).length, 2);
    assert.equal((body.match(/<th scope="col" role="columnheader"/g) ?? []).length, 4);
    for (const row of parseRows(body)) {
      assert.match(row.html, /^<tr id="link-\d+" class="link" role="row"/);
      assert.equal((row.html.match(/<td class="[^"]*" role="cell"[^>]*>/g) ?? []).length, 4);
    }
  });

  test("a row links only to its ticket; Copy names the short link", async () => {
    const code = await c.create("https://example.com/named");
    const row = (await c.rows()).find((r) => r.short === `${tuck.origin}/${code}`);
    assert.match(row.html, new RegExp(`<button [^>]*aria-label="Copy ${tuck.origin}/${code}"`));
    assert.match(row.html, new RegExp(`<button [^>]*title="Copy"`));
    assert.deepEqual(row.html.match(/<a [^>]*>/g), [
      `<a class="short" href="/links/${code}" aria-label="Details for ${tuck.origin}/${code}">`,
    ]);
    assert.equal((row.html.match(/<button /g) ?? []).length, 1);
  });
});

describe("validation table (tests/fixtures/validation.json)", () => {
  const fill = (s) => s.replaceAll("{origin}", tuck.origin).replaceAll("{port}", String(tuck.port));

  for (const row of fixture.rows) {
    const label = `${row.status} ${JSON.stringify(row.input).slice(0, 70)} (${row.note})`;
    test(label, async () => {
      const input = fill(row.input);
      if (row.status === "created") {
        const code = await c.create(input);
        const res = await c.request(`/${code}`);
        assert.equal(res.status, 302);
        assert.equal(res.headers.get("location"), row.stored);
        return;
      }
      const before = (await c.rows()).length;
      const res = await c.post({ url: input });
      assert.equal(res.status, row.status, res.body.slice(0, 300));
      assert.match(res.headers.get("content-type"), /^text\/html/);
      assert.equal(formErrorText(res.body), row.message);
      // Input preserved (rows with control characters or edge whitespace are
      // only checked for status: their preserved form is not specified).
      if (input.trim() === input && !/[\x00-\x1f]/.test(input) && input !== "") {
        assert.ok(res.body.includes(`value="${escapeHtml(input)}"`), "input value preserved");
      }
      assert.equal((await c.rows()).length, before, "no row inserted");
    });
  }
});

// The same server reached by another hostname, as on a LAN address or a
// preview deploy. fetch() cannot set Host, so this uses node:http.
function postAs(host, fields) {
  const body = new URLSearchParams({ url: "", alias: "", ...fields }).toString();
  return new Promise((ok, fail) => {
    const req = httpRequest({
      host: "localhost",
      port: tuck.port,
      path: "/links",
      method: "POST",
      headers: {
        host,
        origin: `http://${host}`,
        "content-type": "application/x-www-form-urlencoded",
        "content-length": Buffer.byteLength(body),
      },
    }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => ok({ status: res.statusCode, body: text }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

describe("self-loop on Tuck's own hostname", () => {
  test("the own hostname is refused on any scheme or port", async () => {
    const host = `tuck.test:${tuck.port}`;
    for (const url of ["https://tuck.test/x", "http://tuck.test/x", "http://tuck.test:9/x", "https://TUCK.test.:8443/x"]) {
      const res = await postAs(host, { url });
      assert.equal(res.status, 422, url);
      assert.ok(res.body.includes("That link points back to Tuck"), url);
    }
  });

  test("the own hostname with a trailing dot in Host is still refused", async () => {
    for (const url of ["http://tuck.test/x", "https://tuck.test./x"]) {
      const res = await postAs(`tuck.test.:${tuck.port}`, { url });
      assert.equal(res.status, 422, url);
      assert.equal(formErrorText(res.body), "That link points back to Tuck. Use a link to another site.", url);
    }
  });

  test("another host on the same server is still allowed", async () => {
    const res = await postAs(`tuck.test:${tuck.port}`, { url: "https://other.test/x" });
    assert.equal(res.status, 303);
  });
});

describe("QR code", () => {
  const IMMUTABLE = "public, max-age=31536000, immutable";

  test("the PNG scans to the short URL, is cached for good and never counts", async () => {
    const code = await c.create(DEST);
    const res = await fetch(`${tuck.origin}/links/${code}/qr.png`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.equal(res.headers.get("cache-control"), IMMUTABLE);
    const { width, height, data } = decodeGrayPng(Buffer.from(await res.arrayBuffer()));
    assert.equal(jsQR(data, width, height)?.data, `${tuck.origin}/${code}`);
    assert.equal((await c.row(code)).count, 0);
  });

  test("the SVG is an image with no style and the same cache", async () => {
    const code = await c.create(DEST);
    const res = await c.request(`/links/${code}/qr.svg`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/svg+xml");
    assert.equal(res.headers.get("cache-control"), IMMUTABLE);
    assert.match(res.body, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 \d+ \d+">/);
    assert.doesNotMatch(res.body, /style|script/);
  });

  test("the ticket shows the SVG and links Save image to the PNG, with no script", async () => {
    const code = await c.create(DEST);
    const { body } = await c.request(`/links/${code}`);
    assert.ok(body.includes(`<img id="qr-code" class="qr-code" src="/links/${code}/qr.svg" alt="QR code for ${tuck.origin}/${code}">`));
    assert.ok(body.includes(`<a id="save-image" class="button" href="/links/${code}/qr.png" download="tuck-${code}.png">`));
  });

  test("an unknown code has no QR code", async () => {
    for (const path of ["/links/zz9zz9/qr.png", "/links/zz9zz9/qr.svg"]) {
      assert.equal((await c.request(path)).status, 404, path);
    }
  });
});

describe("routes and 404", () => {
  test("unknown code is a designed 404 with a home link", async () => {
    const res = await c.request("/nope42");
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type"), /^text\/html/);
    assert.match(res.body, /data-state="404"/);
    assert.match(res.body, /<a\b[^>]*href="\/"/);
  });

  test("nested paths and missing assets are 404 and never count", async () => {
    const code = await c.create(DEST);
    for (const path of [`/${code}/x`, `/x/${code}`, "/assets/missing.js", `/assets/${code}`,
      "/links/zz9zz9", `/links/${code}/x`, "/links/assets"]) {
      const res = await c.request(path);
      assert.equal(res.status, 404, path);
    }
    assert.equal((await c.row(code)).count, 0);
  });

  test("/links/ is the All links page, like /links", async () => {
    const res = await c.request("/links/");
    assert.equal(res.status, 200);
    assert.ok(res.body.includes(">All links</h1>"));
  });

  test("htmx is served as JavaScript", async () => {
    const res = await c.request("/assets/htmx.min.js");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /javascript/);
  });

  test("405 with Allow on known paths", async () => {
    const cases = [
      ["/", "POST", ["GET", "HEAD"]],
      ["/links", "DELETE", ["GET", "HEAD", "POST"]],
      ["/demo-day", "POST", ["GET", "HEAD"]],
      ["/links/demo-day", "POST", ["GET", "HEAD"]],
      ["/links/demo-day/qr.png", "POST", ["GET", "HEAD"]],
    ];
    for (const [path, method, allow] of cases) {
      const res = await c.request(path, { method });
      assert.equal(res.status, 405, `${method} ${path}`);
      const got = (res.headers.get("allow") ?? "").split(",").map((s) => s.trim()).sort();
      assert.deepEqual(got, allow, `${method} ${path} Allow`);
    }
  });
});

describe("aliases", () => {
  test("alias resolves case-insensitively and with one trailing slash, counting once each", async () => {
    const code = await c.create("https://example.com/talk", "Demo-Day");
    assert.equal(code, "demo-day");
    for (const path of ["/DEMO-DAY", "/demo-day/"]) {
      const res = await c.request(path);
      assert.equal(res.status, 302, path);
      assert.equal(res.headers.get("location"), "https://example.com/talk");
    }
    assert.equal((await c.row("demo-day")).count, 2);
  });

  test("a non-ASCII alias that lowercases to ASCII is 422 and creates nothing", async () => {
    // U+212A, the Kelvin sign, lowercases to "k".
    const res = await c.post({ url: DEST, alias: "\u212Ait" });
    assert.equal(res.status, 422);
    assert.equal((await c.request("/kit", { method: "HEAD" })).status, 404);
  });

  test("taken alias is 409 and the original destination is unchanged", async () => {
    await c.create("https://example.com/original", "keep-me");
    const res = await c.post({ url: "https://example.com/other", alias: "keep-me" });
    assert.equal(res.status, 409);
    assert.equal(formErrorText(res.body), "That alias is taken. Try another.");
    assert.ok(res.body.includes('value="https://example.com/other"'), "url preserved");
    assert.ok(res.body.includes('value="keep-me"'), "alias preserved");
    const head = await c.request("/keep-me", { method: "HEAD" });
    assert.equal(head.headers.get("location"), "https://example.com/original");
  });

  test("reserved alias is 409, including the names routes own", async () => {
    const before = (await c.rows()).length;
    // /links and /assets are routed before any code lookup, so an alias there
    // could be created but never reached.
    for (const alias of ["links", "assets", "Links"]) {
      const res = await c.post({ url: "https://example.com/pay", alias });
      assert.equal(res.status, 409, alias);
      assert.equal(formErrorText(res.body), "That alias is reserved. Try another.", alias);
    }
    assert.equal((await c.rows()).length, before);
  });

  test("badly formed alias is 422, names the problem and the rule, and marks the alias field", async () => {
    const rule = "Use 3–32 letters, digits or hyphens.";
    for (const [alias, problem] of [
      ["ab", "That alias is too short."],
      ["-bad", "That alias starts with “-”."],
      ["bad-", "That alias ends with “-”."],
      ["a_b", "That alias has “_”."],
      ["my launch!", "That alias has a space and “!”."],
      ["x".repeat(33), "That alias is too long."],
    ]) {
      const res = await c.post({ url: "https://example.com/a", alias });
      assert.equal(res.status, 422, alias);
      assert.equal(formErrorText(res.body), `${problem} ${rule}`, alias);
      const input = res.body.match(/<input id="alias"[^>]*>/)[0];
      assert.ok(input.includes(`value="${alias}"`), alias);
      assert.match(input, /aria-invalid="true"/, alias);
      assert.doesNotMatch(res.body.match(/<input id="url"[^>]*>/)[0], /aria-invalid/, alias);
    }
  });
});

describe("theme cookie", () => {
  const withCookie = (path, cookie) => c.request(path, { headers: { cookie } });
  // The class attribute of <html>, or null when it has none.
  const htmlClass = (body) => body.match(/<html\b[^>]*>/)[0].match(/\sclass="([^"]*)"/)?.[1] ?? null;

  test("theme=dark and theme=light set the class on <html> before any script", async () => {
    assert.equal(htmlClass((await withCookie("/", "theme=dark")).body), "theme-dark");
    assert.equal(htmlClass((await withCookie("/", "theme=light")).body), "theme-light");
    assert.equal(htmlClass((await withCookie("/", "a=1; theme=dark; b=2")).body), "theme-dark");
  });

  test("the toggle is rendered hidden with aria-pressed matching the cookie", async () => {
    const toggle = (body) => body.match(/<button\b[^>]*id="theme-toggle"[^>]*>/)[0];
    const dark = toggle((await withCookie("/", "theme=dark")).body);
    assert.match(dark, /\shidden[\s>]/);
    assert.match(dark, /aria-pressed="true"/);
    assert.match(dark, /aria-label="Dark theme"/);
    assert.match(toggle((await c.request("/")).body), /aria-pressed="false"/);
  });

  test("no cookie, or an unknown or hostile value, gives no class and echoes nothing", async () => {
    assert.equal(htmlClass((await c.request("/")).body), null);
    for (const cookie of ["theme=darkness", "theme=", "xtheme=dark", "theme=<script>alert(9)</script>"]) {
      const res = await withCookie("/", cookie);
      assert.equal(res.status, 200, cookie);
      assert.equal(htmlClass(res.body), null, cookie);
      assert.ok(!res.body.includes("alert(9)"), cookie);
      assert.ok(!res.body.includes("darkness"), cookie);
    }
  });

  test("the 404 page honours the cookie", async () => {
    const res = await withCookie("/no-such-code", "theme=dark");
    assert.equal(res.status, 404);
    assert.equal(htmlClass(res.body), "theme-dark");
  });
});

describe("database failure", () => {
  // A real D1 error: the links table is renamed away, then restored.
  test("create and redirect answer 503 (never 500), and recover", async () => {
    const code = await c.create(DEST);
    tuck.sql("ALTER TABLE links RENAME TO links_off");
    try {
      const plain = await c.post({ url: "https://example.com/while-down" });
      assert.equal(plain.status, 503);
      assert.match(plain.body, /value="https:\/\/example\.com\/while-down"/);
      assert.match(plain.body, /try again/i);

      const hx = await c.post({ url: "https://example.com/while-down" }, { "hx-request": "true" });
      assert.equal(hx.status, 503);
      assert.match(hx.body, /^<form id="create-form"/);

      const redirect = await c.request(`/${code}`);
      assert.equal(redirect.status, 503);
      assert.equal(redirect.headers.get("location"), null);

      const ticket = await c.request(`/links/${code}`);
      assert.equal(ticket.status, 503);
    } finally {
      tuck.sql("ALTER TABLE links_off RENAME TO links");
    }
    assert.equal((await c.request(`/${code}`)).status, 302);
    assert.equal((await c.row(code)).count, 1);
    assert.equal(await c.create("https://example.com/after-recovery").then(() => "ok"), "ok");
  });
});

describe("security headers", () => {
  const html = async () => [
    await c.request(`/links/${await c.create("https://example.com/ticket-headers")}`),
    await c.request("/"),
    await c.request("/nope42"),
    await c.post({ url: "example.com" }),
    await c.post({ url: "https://example.com/headers", alias: "links" }, { "hx-request": "true" }),
  ];

  test("HTML responses forbid sniffing, framing, inline scripts and referrer paths", async () => {
    for (const res of await html()) {
      assert.match(res.headers.get("content-type"), /^text\/html/);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
      // The whole policy: no script-src, script-src-elem or script-src-attr,
      // so every script falls back to default-src 'self'. The one inline
      // <style> is allowed by hash; no style attribute is allowed.
      assert.equal(
        res.headers.get("content-security-policy"),
        "default-src 'self'; " +
          "style-src 'self' 'sha256-N5na0Ltcz/eR3n0iF80/TvRadXVNYoCKKYFM5IyaDSA='; " +
          "frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
    }
  });

  test("the CSP allows the noscript <style> by its hash", async () => {
    const res = await c.request("/");
    const style = res.body.match(/<noscript><style>([^<]*)<\/style><\/noscript>/)[1];
    const hash = `'sha256-${createHash("sha256").update(style).digest("base64")}'`;
    assert.match(res.headers.get("content-security-policy"), new RegExp(`style-src 'self' ${hash.replaceAll("+", "\\+")}`));
  });

  test("static assets are nosniff; the redirect stays no-store", async () => {
    for (const path of ["/assets/tuck.css", "/assets/htmx.min.js", "/favicon.svg"]) {
      const res = await c.request(path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff", path);
    }
    const code = await c.create("https://example.com/headers-redirect");
    const res = await c.request(`/${code}`);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });
});

describe("llms.txt", () => {
  // The origin llms.txt uses in its examples, replaced by the test server's.
  const PLACEHOLDER = "https://tuck.example";

  test("GET /llms.txt is Markdown served as UTF-8 text and shows the create call", async () => {
    const res = await c.request("/llms.txt");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.match(res.body, /^# Tuck\n\n> /);
    assert.ok(res.body.includes(
      'curl -i -X POST --data-urlencode "url=https://example.com/a/long/path" https://tuck.example/links',
    ));
  });

  test("llms.txt can never be a short code", async () => {
    const res = await c.post({ url: DEST, alias: "llms.txt" });
    assert.equal(res.status, 422);
  });

  test("the documented list pages answer: / with the five newest, /links with every link", async () => {
    const doc = (await c.request("/llms.txt")).body;
    assert.match(doc, /^- `GET \/`: HTML page with the create form and the 5 newest links\.$/m);
    assert.match(doc, /^- `GET \/links`: HTML page listing every link, newest first\.$/m);
    assert.ok(parseRows((await c.request("/")).body).length <= 5);
    const all = await c.request("/links");
    assert.equal(all.status, 200);
    assert.match(all.body, />All links<\/h1>/);
  });

  // A documented curl line as its argv, run without a shell. Words are split
  // on single spaces; a word may be one double-quoted string. Anything a shell
  // would read differently (quotes, $, `, backslash, ;, |, &, <, >, globs) or a flag
  // outside -i -X POST --data-urlencode fails the test.
  function curlArgv(line) {
    const words = line.split(" ").map((word) => {
      const quoted = word.match(/^"([^"$`\\]*)"$/);
      if (quoted) return quoted[1];
      assert.match(word, /^[A-Za-z0-9:/._=-]+$/, `plain word: ${word}`);
      return word;
    });
    assert.deepEqual(words.slice(0, 4), ["curl", "-i", "-X", "POST"]);
    const rest = words.slice(4);
    assert.equal(rest.pop(), `${PLACEHOLDER}/links`);
    assert.ok(rest.length === 2 || rest.length === 4, line);
    for (let i = 0; i < rest.length; i += 2) {
      assert.equal(rest[i], "--data-urlencode");
      assert.match(rest[i + 1], /^(url|alias)=\S+$/);
    }
    return words.slice(1);
  }

  test("each documented curl create runs as written: 303 to the new ticket", async () => {
    const doc = (await c.request("/llms.txt")).body;
    const calls = doc.split("\n").filter((line) => line.startsWith("curl -i -X POST "));
    assert.equal(calls.length, 2);
    const codes = [];
    for (const call of calls) {
      // curl sends no Origin or Sec-Fetch-Site header, as an agent's would.
      const argv = curlArgv(call).map((arg) => arg.replaceAll(PLACEHOLDER, tuck.origin));
      const { stdout } = await promisify(execFile)("curl", argv);
      const head = stdout.split("\r\n\r\n")[0];
      assert.match(head, /^HTTP\/1\.1 303 /);
      const location = head.match(/^location: (.*)$/im)?.[1];
      assert.match(location, /^\/links\/[a-z0-9-]+\?created=1$/);
      codes.push(location.slice("/links/".length, -"?created=1".length));
    }
    assert.match(codes[0], /^[a-km-np-z2-9]{6}$/);
    assert.equal(codes[1], "launch");
    const hop = await c.request("/launch", { method: "HEAD" });
    assert.equal(hop.status, 302);
    assert.equal(hop.headers.get("location"), "https://example.com/a/long/path");
  });
});

describe("web app manifest", () => {
  // Fetched directly, not through c.request: the manifest is a static file,
  // not a route, so it stays out of the "no route answered JSON" record.
  async function get(path) {
    const res = await fetch(tuck.origin + path);
    return { res, bytes: Buffer.from(await res.arrayBuffer()) };
  }

  // Width and height from a PNG's IHDR chunk.
  function pngSize(bytes) {
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "PNG signature");
    assert.equal(bytes.subarray(12, 16).toString("latin1"), "IHDR");
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }

  test("GET /manifest.webmanifest is application/manifest+json with Tuck's fields", async () => {
    const { res, bytes } = await get("/manifest.webmanifest");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/manifest+json");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    const m = JSON.parse(bytes.toString("utf8"));
    assert.equal(m.name, "Tuck");
    assert.equal(m.short_name, "Tuck");
    assert.equal(m.description, "Turn long URLs into short links and count every click.");
    assert.equal(m.start_url, "/");
    assert.equal(m.scope, "/");
    assert.equal(m.display, "standalone");
    assert.equal(m.background_color, "#e7f0e3");
    assert.equal(m.theme_color, "#e7f0e3");
    assert.deepEqual(m.icons, [
      { src: "/assets/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/assets/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/assets/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);
  });

  test("every manifest icon and the apple-touch-icon is a PNG of its stated size", async () => {
    for (const [path, size] of [
      ["/assets/icon-192.png", 192],
      ["/assets/icon-512.png", 512],
      ["/assets/icon-maskable-512.png", 512],
      ["/apple-touch-icon.png", 180],
    ]) {
      const { res, bytes } = await get(path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers.get("content-type"), "image/png", path);
      assert.deepEqual(pngSize(bytes), [size, size], path);
    }
  });

  test("the page head links the manifest and the touch icon and names the app", async () => {
    for (const path of ["/", "/links"]) {
      const { body } = await c.request(path);
      assert.ok(body.includes('<link rel="manifest" href="/manifest.webmanifest">'), path);
      assert.ok(body.includes('<link rel="apple-touch-icon" href="/apple-touch-icon.png">'), path);
      assert.ok(body.includes('<meta name="apple-mobile-web-app-title" content="Tuck">'), path);
      assert.ok(body.includes('<meta name="theme-color" content="#e7f0e3" media="(prefers-color-scheme: light)">'), path);
      assert.ok(body.includes('<meta name="theme-color" content="#131715" media="(prefers-color-scheme: dark)">'), path);
    }
  });

  test("the manifest and icon names can never be short codes", async () => {
    for (const alias of ["manifest.webmanifest", "apple-touch-icon.png"]) {
      const res = await c.post({ url: DEST, alias });
      assert.equal(res.status, 422, alias);
    }
  });
});

describe("escaping and guardrails", () => {
  test("a hostile destination renders escaped, never as an href", async () => {
    const evil = 'https://a.com/?q="><script>x</script>';
    const code = await c.create(evil);
    for (const path of ["/", `/links/${code}`]) {
      const page = await c.request(path);
      assert.ok(!page.body.includes("<script>x</script>"), `no raw script on ${path}`);
      assert.ok(page.body.includes(escapeHtml(evil)), `escaped destination text on ${path}`);
      assert.ok(!page.body.includes(`href="${escapeHtml(evil)}"`), `destination is not an href on ${path}`);
    }
    const res = await c.request(`/${code}`, { method: "HEAD" });
    assert.equal(res.headers.get("location"), evil);
  });

  test("a reflected alias error is escaped", async () => {
    const res = await c.post({ url: "https://example.com/a", alias: '"><b>x</b>' });
    assert.equal(res.status, 422);
    assert.ok(!res.body.includes("<b>x</b>"));
    assert.ok(res.body.includes(escapeHtml('"><b>x</b>')));
  });

  test("?created= on a ticket is never echoed", async () => {
    const code = await c.create(DEST);
    const res = await c.request(`/links/${code}?created=${encodeURIComponent("<script>alert(1)</script>")}`);
    assert.equal(res.status, 200);
    assert.ok(res.body.includes('class="badge"'), "the parameter reached the ticket");
    assert.ok(!res.body.includes("alert(1)"));
  });

  test("the 404 page does not echo the path", async () => {
    const res = await c.request("/<svg onload=x>");
    assert.equal(res.status, 404);
    assert.ok(!/onload/i.test(res.body));
    assert.ok(!/svg%20onload|svg onload/i.test(res.body));
  });

  test("cross-site POST is 403 and inserts nothing", async () => {
    const before = (await c.rows()).length;
    const foreign = await c.post({ url: DEST }, { origin: "https://evil.example" });
    assert.equal(foreign.status, 403);
    // origin "" leaves the header out, so only Sec-Fetch-Site can refuse this
    // (removing that branch turns the test red).
    const fetchSite = await c.post({ url: DEST }, { origin: "", "sec-fetch-site": "cross-site" });
    assert.equal(fetchSite.status, 403);
    assert.equal((await c.rows()).length, before);
  });

  test("no route answered JSON", () => {
    assert.ok(seenContentTypes.length > 50);
    const json = seenContentTypes.filter((s) => /json/i.test(s));
    assert.deepEqual(json, []);
  });
});
