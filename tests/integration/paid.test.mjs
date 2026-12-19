// Paid mode (PLAN.md §9 payment cases) as far as the Worker can observe them:
// one real Tuck process with PAID_MODE on, talking to the fake wallet in
// tests/support/fake-wallet.mjs. Mint-side facts (the payer's token stays
// spendable, change redeems at Testnut) belong to the wallet's own tests.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, describe, test } from "node:test";
import { client } from "../support/http.mjs";
import { startFakeWallet } from "../support/fake-wallet.mjs";
import { ROOT, removeState, startTuck } from "../support/tuck.mjs";

const SECRET = "test-only-bearer";
const BOT_SECRET = "test-only-bot-bearer";
const DEST = "https://example.com/paid?x=1";

let tuck;
let wallet;
let c;
let requesters = 0;

before(async () => {
  wallet = await startFakeWallet(SECRET);
  tuck = await startTuck({ vars: {
    PAID_MODE: "on", WALLET_URL: wallet.url, WALLET_SECRET: SECRET, BOT_SECRET,
  } });
  c = client(tuck.origin);
}, { timeout: 240_000 });

after(async () => {
  await tuck?.stop();
  if (tuck) removeState(tuck.stateDir);
  await wallet?.stop();
});

// A web requester is the random id in the tuck_requester cookie (one open
// order each); the rate limit counts by the client IP that Cloudflare's edge
// puts in cf-connecting-ip (local wrangler passes it through). Each
// reservation here gets its own of both.
function requester() {
  const n = ++requesters;
  return { cookie: `tuck_requester=${String(n).padStart(22, "r")}`, "cf-connecting-ip": `198.51.100.${n}` };
}
// The site's security headers, with checkout's stricter Referrer-Policy.
const CHECKOUT_HEADERS = {
  "referrer-policy": "no-referrer", "cache-control": "no-store", "x-robots-tag": "noindex",
  "x-content-type-options": "nosniff",
};

function assertCheckoutHeaders(res) {
  for (const [name, value] of Object.entries(CHECKOUT_HEADERS)) assert.equal(res.headers.get(name), value, name);
  const csp = res.headers.get("content-security-policy") ?? "";
  for (const directive of ["default-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'"]) {
    assert.ok(csp.split(/;\s*/).includes(directive), `${directive} in "${csp}"`);
  }
}

async function reserve(alias, headers = {}) {
  const res = await c.post({ url: DEST, alias }, { ...requester(), ...headers });
  assert.equal(res.status, 303, res.body.slice(0, 300));
  const path = res.headers.get("location");
  assert.match(path, /^\/checkout\/[A-Za-z0-9_-]{43}$/);
  return path;
}

function pay(path, token) {
  return c.request(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: tuck.origin },
    body: new URLSearchParams({ token }).toString(),
  });
}

// Runs SQL against this Tuck's local D1 from outside the Worker; returns rows.
function d1(sql) {
  const run = spawnSync("uv", ["run", "pywrangler", "d1", "execute", "DB", "--local", "--json",
    "--persist-to", tuck.stateDir, "--command", sql], { cwd: ROOT, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout.slice(run.stdout.indexOf("[")))[0].results;
}

// The checkout page names its state on <main>, as the 404 page does.
const stateOf = (res) => res.body.match(/<main id="checkout"[^>]*\bdata-state="(\w+)"/)?.[1];
const settles = () => wallet.requests.filter((r) => r.path === "/v1/settle");
const lastOrderId = () => settles().at(-1).body.order_id;

async function payExpect(path, token, state, status = 200) {
  const res = await pay(path, token);
  assert.equal(res.status, status);
  assert.equal(stateOf(res), state);
  return res;
}

describe("reservation", () => {
  test("an alias is held, not created: 404 and unlisted until paid", async () => {
    const path = await reserve("held-alias");
    const page = await c.request(path);
    assert.equal(page.status, 200);
    assert.equal(stateOf(page), "reserved");
    // What is being paid for: the destination as text, never as a link.
    assert.ok(page.body.includes('title="https://example.com/paid?x=1"'), "destination shown");
    assert.doesNotMatch(page.body, /href="https:\/\/example\.com/);
    assert.match(page.body, /<textarea id="token" name="token"/);
    assert.equal((await c.request("/held-alias")).status, 404);
    assert.equal((await c.request("/held-alias", { method: "HEAD" })).status, 404);
    assert.equal(await c.row("held-alias"), undefined);
    assert.equal((await c.post({ url: DEST, alias: "held-alias" }, requester())).status, 409);
  });

  test("the home page states the price of an alias", async () => {
    assert.match((await c.request("/")).body, /A custom alias costs 10 sat/);
  });

  test("random links stay free", async () => {
    const code = await c.create(DEST);
    assert.equal((await c.request(`/${code}`)).status, 302);
    assert.equal(settles().length, 0);
  });

  test("htmx gets HX-Redirect to the checkout", async () => {
    const res = await c.post({ url: DEST, alias: "htmx-alias" },
      { ...requester(), "hx-request": "true" });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("hx-redirect"), /^\/checkout\/[A-Za-z0-9_-]{43}$/);
  });

  test("one open reservation per cookie; the IP does not decide it", async () => {
    const first = await c.post({ url: DEST, alias: "one-open-a" }, { "cf-connecting-ip": "203.0.113.3" });
    assert.equal(first.status, 303);
    const set = first.headers.get("set-cookie");
    assert.match(set, /^tuck_requester=[A-Za-z0-9_-]{22}; Path=\/; Max-Age=86400; HttpOnly; SameSite=Lax$/);
    const cookie = set.split(";")[0];
    const again = await c.post({ url: DEST, alias: "one-open-b" }, { cookie, "cf-connecting-ip": "203.0.113.4" });
    assert.equal(again.status, 429);
    assert.match(again.body, /You already have an open checkout\./);
    assert.equal(again.headers.get("set-cookie"), null);
    const sameIp = await c.post({ url: DEST, alias: "one-open-c" }, { "cf-connecting-ip": "203.0.113.3" });
    assert.equal(sameIp.status, 303);
    const [row] = d1("SELECT requester, source FROM orders WHERE alias = 'one-open-a'");
    assert.match(row.requester, /^[0-9a-f]{64}$/);
    assert.match(row.source, /^[0-9a-f]{64}$/);
  }, { timeout: 60_000 });

  test("a new cookie from the same IP hits 429 after 5 reservations in an hour", async () => {
    const ip = { "cf-connecting-ip": "203.0.113.50" };
    for (let i = 0; i < 5; i++) {
      // No cookie: every request is a new requester, as after clearing cookies.
      const res = await c.post({ url: DEST, alias: `per-ip-${i}` }, ip);
      assert.equal(res.status, 303, `reservation ${i + 1}`);
    }
    const sixth = await c.post({ url: DEST, alias: "per-ip-5" }, ip);
    assert.equal(sixth.status, 429);
    assert.match(sixth.body, /Too many checkouts from this network in the last hour\./);
    assert.equal(await c.row("per-ip-5"), undefined);
    const elsewhere = await c.post({ url: DEST, alias: "per-ip-5" }, { "cf-connecting-ip": "203.0.113.51" });
    assert.equal(elsewhere.status, 303);
  });

  test("a Pay POST with Origin: null passes only when Sec-Fetch-Site says same-origin", async () => {
    // no-referrer makes Chromium send Origin: null on the page's own no-JS POST.
    const path = await reserve("null-origin");
    const post = (headers) => c.request(path, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "null", ...headers },
      body: new URLSearchParams({ token: "not a token" }).toString(),
    });
    assert.equal((await post({ "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await post({ "sec-fetch-site": "same-site" })).status, 403);
    assert.equal((await post({})).status, 403);
    const same = await post({ "sec-fetch-site": "same-origin" });
    assert.equal(same.status, 422);
    assert.equal(stateOf(same), "reserved");
  });

  test("checkout responses are no-referrer, no-store, noindex and first-party only", async () => {
    const created = await c.post({ url: DEST, alias: "hdr-alias" }, requester());
    assert.equal(created.headers.get("referrer-policy"), "no-referrer");
    const path = created.headers.get("location");
    const page = await c.request(path);
    const refused = await pay(path, "not a token");
    const paid = await pay(path, "cashuAexact");
    const missing = await c.request(`/checkout/${"a".repeat(43)}`);
    const wrongMethod = await c.request(path, { method: "PUT" });
    // The change claim, the one page that shows a token.
    const over = await reserve("hdr-change");
    const unpaidChange = await c.request(`${over}/change`);
    await pay(over, "cashuAover");
    const change = await c.request(`${over}/change`);
    assert.match(change.body, /<textarea[^>]*\breadonly>cashuB/);
    const changePost = await c.request(`${over}/change`, { method: "POST", headers: { origin: tuck.origin } });
    for (const res of [page, refused, paid, missing, wrongMethod, unpaidChange, change, changePost]) {
      assertCheckoutHeaders(res);
    }
    for (const res of [page, refused, paid, unpaidChange, change]) {
      // Anything the page loads or posts to; plain <a> links (the footer's
      // GitHub link) load nothing and send no Referer under no-referrer.
      const urls = [...res.body.matchAll(/<(?!a\b)\w+\b[^>]*?\b(?:src|href|action)="([^"]*)"/g)]
        .map((m) => m[1]);
      assert.ok(urls.length > 0);
      for (const url of urls) assert.match(url, /^\/(?!\/)/, `first-party ${url}`);
    }
  });

  test("the posted token is never echoed back", async () => {
    const path = await reserve("echo-alias");
    // [token, a fragment of it that must not appear in the page]
    for (const [token, mark] of [["cashuAunder", "Aunder"], ["cashuA<i>not-echoed", "not-echoed"],
      ["cashuAexact", "Aexact"]]) {
      const res = await pay(path, token);
      assert.ok(!res.body.includes(mark), token);
    }
  });

  test("an unknown capability is a 404", async () => {
    assert.equal((await c.request(`/checkout/${"a".repeat(43)}`)).status, 404);
  });
});

describe("payment cases", () => {
  test("exact: active, redirects and counts; bearer and body sent", async () => {
    const path = await reserve("pay-exact");
    await payExpect(path, "cashuAexact", "active");
    const sent = settles().at(-1);
    assert.equal(sent.auth, `Bearer ${SECRET}`);
    assert.match(sent.body.order_id, /^ord_[a-z2-7]{26}$/);
    assert.deepEqual(sent.body, { order_id: sent.body.order_id, token: "cashuAexact", price_sat: 10 });
    assert.equal(wallet.settlements.get(sent.body.order_id), 1);
    const hop = await c.request("/pay-exact");
    assert.equal(hop.status, 302);
    assert.equal(hop.headers.get("location"), DEST);
    assert.equal((await c.row("pay-exact")).count, 1);
  });

  test("overpaid: active, change recorded", async () => {
    const path = await reserve("pay-over");
    const res = await payExpect(path, "cashuAover", "active");
    assert.match(res.body, /Your change of 5 sat is held for you\./);
    assert.ok(res.body.includes(`href="${path}/change"`), "claim link");
  });

  test("change claim: the same token on every visit, with checkout headers", async () => {
    const path = await reserve("pay-change");
    await payExpect(path, "cashuAover", "active");
    const orderId = lastOrderId();
    const first = await c.request(`${path}/change`);
    const second = await c.request(`${path}/change`);
    assert.equal(first.status, 200);
    assertCheckoutHeaders(first);
    const token = (res) => res.body.match(/<textarea[^>]*>(cashu[AB][^<]*)<\/textarea>/)?.[1];
    assert.equal(token(first), `cashuBchange_${orderId}`);
    assert.equal(token(second), token(first));
    assert.match(first.body, /5 sat/);
    const claims = wallet.requests.filter((r) => r.path === `/v1/orders/${orderId}/change`);
    assert.equal(claims.length, 2);
    assert.equal(claims[0].auth, `Bearer ${SECRET}`);
  });

  test("change claim: not yet before payment, none for an exact payment, 404 with a bad capability", async () => {
    const path = await reserve("pay-nochange");
    const early = await c.request(`${path}/change`);
    assert.equal(early.status, 409);
    assert.match(early.body, /No change is available yet: the payment has not settled\./);
    await payExpect(path, "cashuAexact", "active");
    const res = await c.request(`${path}/change`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.body, /<textarea/);
    assert.match(res.body, /no change/);
    assert.equal((await c.request(`/checkout/${"A".repeat(43)}/change`)).status, 404);
    assert.equal((await c.request(`${path}/change/x`)).status, 404);
  });

  test("underpaid: reserved, not spent, and a retry can pay", async () => {
    const path = await reserve("pay-under");
    const res = await payExpect(path, "cashuAunder", "reserved");
    assert.match(res.body, /worth less than the price and fees\. Nothing was spent\./);
    // The refusal is tied to the token field, which takes focus.
    assert.match(res.body, /<textarea id="token"[^>]*aria-invalid="true" aria-describedby="pay-error" autofocus>/);
    assert.match(res.body, /<p id="pay-error"[^>]*><svg/);
    assert.equal((await c.request("/pay-under")).status, 404);
    await payExpect(path, "cashuAexact", "active");
  });

  test("garbled token: 422 and no wallet request", async () => {
    const path = await reserve("pay-garbled");
    const before = wallet.requests.length;
    const res = await payExpect(path, "not a token", "reserved", 422);
    assert.match(res.body, /That is not a Cashu token\. Nothing was spent\./);
    assert.equal(wallet.requests.length, before);
  });

  test("wrong mint and already spent: reserved with a clear message", async () => {
    const path = await reserve("pay-wrong");
    assert.match((await payExpect(path, "cashuAwrongmint", "reserved")).body, /Testnut mint only/);
    assert.match((await payExpect(path, "cashuAspent", "reserved")).body, /already spent/);
    assert.equal(wallet.settlements.get(lastOrderId()), undefined);
  });

  test("replay after success: unchanged, no new wallet call", async () => {
    const path = await reserve("pay-replay");
    await payExpect(path, "cashuAexact", "active");
    const before = wallet.requests.length;
    await payExpect(path, "cashuAexact", "active");
    assert.equal((await c.request(path)).status, 200);
    assert.equal(wallet.requests.length, before);
  });

  test("simultaneous submits: one wallet call, one settlement", async () => {
    const path = await reserve("pay-twice");
    const before = settles().length;
    const both = await Promise.all([pay(path, "cashuAslow"), pay(path, "cashuAslow")]);
    assert.deepEqual(both.map((r) => r.status), [200, 200]);
    assert.equal(settles().length, before + 1);
    assert.equal(wallet.settlements.get(lastOrderId()), 1);
    assert.equal(stateOf(await c.request(path)), "active");
  });

  test("mint outage: reserved, then a retry pays", async () => {
    const path = await reserve("pay-outage");
    assert.match((await payExpect(path, "cashuAoutage", "reserved")).body, /The mint did not answer/);
    await payExpect(path, "cashuAexact", "active");
  });

  test("crash after the mint accepts: uncertain, then reconciled once", async () => {
    const path = await reserve("pay-crash");
    await payExpect(path, "cashuAcrash", "uncertain");
    assert.equal((await c.request("/pay-crash")).status, 404);
    assert.equal(stateOf(await c.request(path)), "active");
    assert.equal(stateOf(await c.request(path)), "active");
    assert.equal(wallet.settlements.get(lastOrderId()), 1);
    assert.equal((await c.request("/pay-crash")).status, 302);
  });

  test("off-contract wallet answer: uncertain, never paid", async () => {
    const path = await reserve("pay-garbage");
    await payExpect(path, "cashuAgarbage", "uncertain");
    assert.equal((await c.request("/pay-garbage")).status, 404);
    assert.equal(stateOf(await c.request(path)), "active");
  });

  test("pending: uncertain until the wallet answers, then reconciled", async () => {
    const paid = await reserve("pend-paid");
    await payExpect(paid, "cashuApending", "uncertain");
    const paidId = lastOrderId();
    const shown = await c.request(paid);
    assert.equal(stateOf(shown), "uncertain");
    assert.ok(shown.body.includes(`hx-get="${paid}" hx-trigger="every 3s"`), "the page polls itself");
    // An htmx poll that finds nothing new answers 204, so nothing is swapped.
    const poll = () => c.request(paid, { headers: { "hx-request": "true" } });
    const unchanged = await poll();
    assert.equal(unchanged.status, 204);
    assert.equal(unchanged.body, "");
    assertCheckoutHeaders(unchanged);
    wallet.settleLater(paidId);
    const settled = await poll();
    assert.equal(settled.status, 200);
    assert.equal(stateOf(settled), "active");
    assert.doesNotMatch(settled.body, /hx-trigger/);

    const refused = await reserve("pend-refused");
    await payExpect(refused, "cashuApending", "uncertain");
    wallet.failLater(lastOrderId());
    assert.equal(stateOf(await c.request(refused)), "reserved");
  });
});

describe("expiry", () => {
  test("TTL expires reserved orders only; in-flight orders are untouched", async () => {
    const idle = await reserve("exp-idle");
    const busy = await reserve("exp-busy");
    await payExpect(busy, "cashuApending", "uncertain");
    const busyId = lastOrderId();
    // Move both deadlines into the past instead of waiting 10 minutes.
    d1("UPDATE orders SET expires_at = 0 WHERE alias IN ('exp-idle', 'exp-busy')");

    const expired = await c.request(idle);
    assert.equal(stateOf(expired), "expired");
    assert.match(expired.body, /alias is free again/);
    assert.equal(stateOf(await pay(idle, "cashuAexact")), "expired");
    assert.equal(stateOf(await c.request(await reserve("exp-idle"))), "reserved");

    assert.equal(stateOf(await c.request(busy)), "uncertain");
    wallet.settleLater(busyId);
    assert.equal(stateOf(await c.request(busy)), "active");
    assert.equal((await c.request("/exp-busy")).status, 302);
  }, { timeout: 60_000 });
});

describe("D1 batch atomicity", () => {
  test("a failing statement rolls back the whole paid -> active batch", async () => {
    const path = await reserve("batch-fail");
    // Make the second statement of the batch (the alias row flip) fail.
    d1(`CREATE TRIGGER fail_publish BEFORE UPDATE OF status ON links
        WHEN NEW.code = 'batch-fail' BEGIN SELECT RAISE(ABORT, 'test: publish fails'); END`);
    try {
      const failed = await pay(path, "cashuAexact");
      assert.equal(failed.status, 503);
      // A page, not plain text, so an htmx submit has something to swap in.
      assert.equal(stateOf(failed), "unavailable");
      assertCheckoutHeaders(failed);
      // app.ts swaps a 503 only when it names its target.
      assert.equal(failed.headers.get("hx-retarget"), "#checkout");
      // The settlement committed on its own; the batch's order update did not.
      assert.deepEqual(d1("SELECT state FROM orders WHERE alias = 'batch-fail'"), [{ state: "paid" }]);
      assert.deepEqual(d1("SELECT status FROM links WHERE code = 'batch-fail'"), [{ status: "reserved" }]);
      assert.equal((await c.request("/batch-fail")).status, 404);
    } finally {
      d1("DROP TRIGGER IF EXISTS fail_publish");
    }
    assert.equal(stateOf(await c.request(path)), "active");
    assert.equal((await c.request("/batch-fail")).status, 302);
    assert.equal(wallet.settlements.get(lastOrderId()), 1);
  }, { timeout: 60_000 });
});

describe("bot requester", () => {
  const npub = (n) => `npub:${String(n).repeat(64).slice(0, 64)}`;
  const BEARER = `Bearer ${BOT_SECRET}`;
  // The bot sends no cookie; each call comes from a different address.
  const asBot = (alias, who, auth = BEARER) => c.post({ url: DEST, alias, requester: who },
    { "cf-connecting-ip": `198.51.100.${++requesters % 250}`, authorization: auth });
  const orderOf = (alias) => d1(`SELECT requester, source FROM orders WHERE alias = '${alias}'`)[0];

  test("with the bot secret, the npub is the requester and the rate-limit source", async () => {
    const first = await asBot("bot-one", npub("a"));
    assert.equal(first.status, 303);
    assert.match(first.headers.get("location"), /^\/checkout\/[A-Za-z0-9_-]{43}$/);
    assert.equal(first.headers.get("set-cookie"), null);
    // Another address, the same npub: still one open order.
    const again = await asBot("bot-two", npub("a"));
    assert.equal(again.status, 429);
    assert.match(again.body, /You already have an open checkout\./);
    assert.equal((await asBot("bot-three", npub("b"))).status, 303);
    // Both stored hashes are of the npub, not of an address.
    const row = orderOf("bot-one");
    assert.match(row.requester, /^[0-9a-f]{64}$/);
    assert.equal(row.source, row.requester);
  }, { timeout: 60_000 });

  test("a requester field or a bearer without the right secret is a 403", async () => {
    const cases = [
      ["no bearer", npub("c"), ""],
      ["wrong bearer", npub("c"), "Bearer wrong"],
      ["secret plus a byte", npub("c"), `${BEARER}x`],
      ["lowercase scheme", npub("c"), `bearer ${BOT_SECRET}`],
      ["bearer, no requester", "", "Bearer wrong"],
      ["right bearer, malformed npub", "npub:xyz", BEARER],
      ["right bearer, uppercase hex", `npub:${"A".repeat(64)}`, BEARER],
      ["right bearer, empty requester", "", BEARER],
    ];
    for (const [label, who, auth] of cases) {
      const alias = `bot-403-${cases.findIndex((x) => x[0] === label)}`;
      const res = await asBot(alias, who, auth);
      assert.equal(res.status, 403, label);
      assert.equal(await c.row(alias), undefined, label);
    }
    assert.equal(d1("SELECT count(*) AS n FROM orders WHERE alias LIKE 'bot-403-%'")[0].n, 0);
  }, { timeout: 60_000 });

  test("a browser without a requester field or bearer is unaffected", async () => {
    assert.equal((await c.post({ url: DEST, alias: "web-plain" }, requester())).status, 303);
  });
});
