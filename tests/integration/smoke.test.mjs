// API and integration smoke (PLAN.md §8), plus the AI-risk guardrails that
// need a running server. One real Tuck process with its own temp state.
// Expected values are literals or come from tests/fixtures/validation.json.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { client, escapeHtml, parseRows, seenContentTypes } from "../support/http.mjs";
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

async function totalClicks() {
  return (await c.rows()).reduce((sum, r) => sum + r.count, 0);
}

describe("redirect", () => {
  test("create returns a link with 0 clicks, marked just created", async () => {
    const code = await c.create(DEST);
    assert.match(code, /^[a-km-np-z2-9]{6}$/);
    const page = await c.request(`/?created=${code}`);
    assert.equal(page.status, 200);
    const row = (await c.rows()).find((r) => r.short === `${tuck.origin}/${code}`);
    assert.ok(row, `row for ${code} is listed with its absolute short URL`);
    assert.equal(row.count, 0);
    const marked = parseRows(page.body).find((r) => r.short === `${tuck.origin}/${code}`);
    assert.equal(marked.state, "just-created");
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

  test("GET /links without HX-Request is a 303 to /", async () => {
    const res = await c.request("/links");
    assert.equal(res.status, 303);
    assert.equal(new URL(res.headers.get("location"), tuck.origin).href, `${tuck.origin}/`);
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
  test("success is 201 with the #links fragment", async () => {
    const res = await c.post({ url: "https://example.com/htmx" }, { "hx-request": "true" });
    assert.equal(res.status, 201);
    assert.match(res.body, /id="links"/);
    assert.match(res.body, /https:\/\/example\.com\/htmx/);
  });

  test("422 retargets the form with outerHTML", async () => {
    const res = await c.post({ url: "example.com/x" }, { "hx-request": "true" });
    assert.equal(res.status, 422);
    assert.equal(res.headers.get("hx-retarget"), "#create-form");
    assert.equal(res.headers.get("hx-reswap"), "outerHTML");
    assert.match(res.body, /id="create-form"/);
    assert.match(res.body, /Add https:\/\/ to the start/);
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
      if (row.message) assert.ok(res.body.includes(row.message), `body mentions "${row.message}"`);
      assert.match(res.body, /id="form-error"[^>]*>[\s\S]*?\S[\s\S]*?<\/p>/, "#form-error has a message");
      // Input preserved (rows with control characters or edge whitespace are
      // only checked for status: their preserved form is not specified).
      if (input.trim() === input && !/[\x00-\x1f]/.test(input) && input !== "") {
        assert.ok(res.body.includes(`value="${escapeHtml(input)}"`), "input value preserved");
      }
      assert.equal((await c.rows()).length, before, "no row inserted");
    });
  }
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
    for (const path of [`/${code}/x`, `/x/${code}`, "/assets/missing.js", `/assets/${code}`]) {
      const res = await c.request(path);
      assert.equal(res.status, 404, path);
    }
    assert.equal((await c.row(code)).count, 0);
  });

  test("htmx is served as JavaScript", async () => {
    const res = await c.request("/assets/htmx.min.js");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /javascript/);
  });

  test("405 with Allow on known paths", async () => {
    const cases = [
      ["/", "POST", ["GET", "HEAD"]],
      ["/links", "DELETE", ["GET", "POST"]],
      ["/demo-day", "POST", ["GET", "HEAD"]],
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

  test("taken alias is 409 and the original destination is unchanged", async () => {
    await c.create("https://example.com/original", "keep-me");
    const res = await c.post({ url: "https://example.com/other", alias: "keep-me" });
    assert.equal(res.status, 409);
    assert.ok(res.body.includes('value="https://example.com/other"'), "url preserved");
    assert.ok(res.body.includes('value="keep-me"'), "alias preserved");
    const head = await c.request("/keep-me", { method: "HEAD" });
    assert.equal(head.headers.get("location"), "https://example.com/original");
  });

  test("reserved alias is 409", async () => {
    const before = (await c.rows()).length;
    const res = await c.post({ url: "https://example.com/pay", alias: "checkout" });
    assert.equal(res.status, 409);
    assert.equal((await c.rows()).length, before);
  });

  test("badly formed alias is 422 and states the rule", async () => {
    for (const alias of ["ab", "-bad", "bad-", "a_b", "x".repeat(33)]) {
      const res = await c.post({ url: "https://example.com/a", alias });
      assert.equal(res.status, 422, alias);
    }
  });
});

describe("escaping and guardrails", () => {
  test("a hostile destination renders escaped, never as an href", async () => {
    const evil = 'https://a.com/?q="><script>x</script>';
    const code = await c.create(evil);
    const page = await c.request("/");
    assert.ok(!page.body.includes("<script>x</script>"), "no raw script");
    assert.ok(page.body.includes(escapeHtml(evil)), "escaped destination text");
    assert.ok(!page.body.includes(`href="${escapeHtml(evil)}"`), "destination is not an href");
    const res = await c.request(`/${code}`, { method: "HEAD" });
    assert.equal(res.headers.get("location"), evil);
  });

  test("a reflected alias error is escaped", async () => {
    const res = await c.post({ url: "https://example.com/a", alias: '"><b>x</b>' });
    assert.equal(res.status, 422);
    assert.ok(!res.body.includes("<b>x</b>"));
    assert.ok(res.body.includes(escapeHtml('"><b>x</b>')));
  });

  test("?created= is never echoed", async () => {
    const res = await c.request(`/?created=${encodeURIComponent("<script>alert(1)</script>")}`);
    assert.equal(res.status, 200);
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
