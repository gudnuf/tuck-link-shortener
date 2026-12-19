// Coarse click details against a real Worker (docs/clicks/PLAN.md): a redirect
// with visitor headers lands in the right aggregate, HEAD records nothing, and
// a broken visits table still redirects with a 302.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { client } from "../support/http.mjs";
import { removeState, startTuck } from "../support/tuck.mjs";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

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

// "label count" pairs of one stats group, in page order.
function group(body, heading) {
  const section = body.match(new RegExp(`<h2 class="stats-heading">${heading}</h2>([\\s\\S]*?)</section>`));
  if (!section) return null;
  return [...section[1].matchAll(/<span class="bar-label">([^<]*)<\/span><span class="bar-count">(\d+)</g)].map(
    ([, label, n]) => `${label} ${n}`,
  );
}

// The details are written after the redirect is sent, so wait for them.
async function statsWhen(code, ready) {
  for (let i = 0; i < 40; i++) {
    const res = await c.request(`/${code}/stats`);
    if (ready(res.body)) return res;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`stats for ${code} never matched`);
}

test("a redirect with visitor headers lands in its aggregate, keeping only classes", async () => {
  const code = await c.create("https://example.com/visits");
  const headers = { "user-agent": IPHONE, referer: "https://news.example.com/item?id=42&token=SECRET" };
  for (let i = 0; i < 2; i++) assert.equal((await c.request(`/${code}`, { headers })).status, 302);
  assert.equal((await c.request(`/${code}`, { headers: { "user-agent": "curl/8.7.1" } })).status, 302);

  const res = await statsWhen(code, (body) => /3 clicks in all\. 3 in the last 14 days/.test(body));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("content-type"), /^text\/html/);
  assert.match(res.body, /3 clicks in all\. 3 in the last 14 days, 1 of them from bots\./);
  assert.deepEqual(group(res.body, "Devices"), ["Mobile 2", "Desktop 1"]);
  assert.deepEqual(group(res.body, "Browsers"), ["Safari 2", "Other 1"]);
  assert.deepEqual(group(res.body, "Referrers"), ["news.example.com 2", "Direct 1"]);
  // request.cf.country under local dev is whatever wrangler's cf data says.
  const countries = group(res.body, "Countries");
  assert.equal(countries.reduce((sum, s) => sum + Number(s.split(" ").at(-1)), 0), 3);
  for (const s of countries) assert.match(s, /^([A-Z][A-Z0-9]|Tor|Unknown) \d+$/);
  const days = [...res.body.matchAll(/<li class="day"[^>]*><span class="visually-hidden">([^<]*)</g)].map((m) => m[1]);
  assert.equal(days.length, 14);
  assert.match(days.at(-1), /^[A-Z][a-z]{2} \d{1,2}: 3 clicks$/);
  for (const leak of ["SECRET", "item?id", "iPhone OS", "curl/"]) assert.ok(!res.body.includes(leak), leak);
});

test("HEAD and the stats page itself record nothing", async () => {
  const code = await c.create("https://example.com/visits-head");
  assert.equal((await c.request(`/${code}`, { method: "HEAD" })).status, 302);
  await c.request(`/${code}/stats`);
  await new Promise((r) => setTimeout(r, 500));
  const res = await c.request(`/${code}/stats`);
  assert.match(res.body, /0 clicks in all\. 0 in the last 14 days\./);
  assert.match(res.body, /<p class="stats-empty">No clicks in the last 14 days\.<\/p>/);
});

test("a broken visits table still redirects with 302 and counts the click", async () => {
  const code = await c.create("https://example.com/visits-broken");
  tuck.sql("ALTER TABLE visits RENAME TO visits_away");
  try {
    const res = await c.request(`/${code}`, { headers: { "user-agent": IPHONE } });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://example.com/visits-broken");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal((await c.row(code)).count, 1);
    // The stats page reads the table too, so it is the one that fails.
    assert.equal((await c.request(`/${code}/stats`)).status, 503);
    for (let i = 0; i < 40 && !tuck.log().includes("tuck: click details failed"); i++) {
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.match(tuck.log(), /tuck: click details failed: \w+/);
  } finally {
    tuck.sql("ALTER TABLE visits_away RENAME TO visits");
  }
  assert.equal((await c.request(`/${code}`)).status, 302);
  assert.equal((await c.row(code)).count, 2);
});

test("stats routes: unknown codes are 404, other methods 405", async () => {
  assert.equal((await c.request("/nope42/stats")).status, 404);
  assert.equal((await c.request("/links/stats")).status, 404);
  const code = await c.create("https://example.com/visits-routes");
  const post = await c.request(`/${code}/stats`, { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  const row = (await c.request("/")).body;
  assert.ok(row.includes(`<a class="stats-link" href="/${code}/stats">`));
});
