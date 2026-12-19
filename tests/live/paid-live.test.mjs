// Live paid E2E (PLAN.md §9 payment cases), opt-in: `npm run test:paid-live`
// inside `nix develop`. The real Worker and the real wallet service run
// against live Testnut; the payer is a disposable wallet funded from
// Testnut's auto-paid quotes. Test sats only. The merchant's balance comes
// from the wallet's own state (GET /v1/balance), never from arithmetic here.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { client } from "../support/http.mjs";
import { buildRust, startPaidStack, step } from "../support/paid-stack.mjs";

const DEST = "https://example.com/live";
const run = Date.now().toString(36);
let stack;
let c;
let ip = 0;

before(async () => {
  await step("cargo build", () => buildRust());
  stack = await startPaidStack({ label: "tuck-paid-live" });
  c = client(stack.tuck.origin);
  const funded = await step("payer funding", () => stack.payer("fund", 128));
  console.log(`payer funded: ${funded.balance_sat} sat`);
}, { timeout: 600_000 });

after(async () => {
  if (!stack) return;
  // Nothing secret reached the wallet's log, and no token did either.
  const log = stack.walletLogs();
  for (const s of stack.secrets()) assert.ok(!log.includes(s), "a secret is in the wallet log");
  assert.doesNotMatch(log, /cashu[AB]/);
  await stack.stop();
});

async function reserve(alias) {
  const res = await c.post({ url: DEST, alias }, { "cf-connecting-ip": `203.0.113.${++ip}` });
  assert.equal(res.status, 303, res.body.slice(0, 200));
  return stack.tuck.origin + res.headers.get("location");
}

const stateOf = (body) => body.match(/Order state: <strong>(\w+)<\/strong>/)?.[1];
const page = async (checkout) => stateOf((await c.request(new URL(checkout).pathname)).body);

// Runs `body` and returns the merchant's balance change across it.
async function delta(body) {
  const before = await stack.balance();
  const out = await body();
  const now = await stack.balance();
  return { merchant: now.merchant_sat - before.merchant_sat, owed: now.owed_sat - before.owed_sat, out };
}

async function redirects(alias, count) {
  const hop = await c.request(`/${alias}`);
  assert.equal(hop.status, 302);
  assert.equal(hop.headers.get("location"), DEST);
  assert.equal((await c.row(alias)).count, count);
}

const tokens = {};

test("exact: active, the alias redirects and counts, merchant +10", async () => {
  const alias = `ex-${run}`;
  const checkout = await reserve(alias);
  const d = await delta(() => stack.payer("pay", checkout, 11));
  assert.deepEqual([d.out.status, d.out.state], [200, "active"]);
  assert.deepEqual([d.merchant, d.owed], [10, 0]);
  const spent = stack.payer("check", d.out.token_id);
  assert.equal(spent.unspent, 0, "the payer's token is spent");
  await redirects(alias, 1);
  tokens.exact = { id: d.out.token_id, checkout };
  console.log(`exact: sent 11, merchant +${d.merchant}, owed +${d.owed}`);
});

test("overpaid: change claimed twice is the same token, and the payer redeems it", async () => {
  const alias = `ov-${run}`;
  const checkout = await reserve(alias);
  const d = await delta(() => stack.payer("pay", checkout, 16));
  assert.deepEqual([d.out.status, d.out.state], [200, "active"]);
  assert.deepEqual([d.merchant, d.owed], [10, 5]);
  const first = stack.payer("claim", checkout);
  const second = stack.payer("claim", checkout);
  assert.equal(first.change_sat, 5);
  assert.match(first.token_id, /^[0-9a-f]{16}$/);
  assert.equal(second.token_id, first.token_id);
  const redeemed = stack.payer("redeem", first.token_id);
  assert.equal(redeemed.received_sat, 4, "5 sat of change less the 1 sat input fee");
  // Once the mint reports it spent, the claim shows no token and the wallet
  // stops counting it as owed.
  const after = await delta(async () => stack.payer("claim", checkout));
  assert.equal(after.out.token_id, null);
  assert.deepEqual([after.merchant, after.owed], [0, -5]);
  await redirects(alias, 1);
  console.log(`overpaid: sent 16, merchant +10, change 5 claimed twice, redeemed ${redeemed.received_sat}`);
});

test("underpaid: reserved, the token is not spent, the alias stays held", async () => {
  const alias = `un-${run}`;
  const checkout = await reserve(alias);
  const d = await delta(() => stack.payer("pay", checkout, 5));
  assert.deepEqual([d.out.status, d.out.state], [200, "reserved"]);
  assert.deepEqual([d.merchant, d.owed], [0, 0]);
  const body = (await c.request(new URL(checkout).pathname)).body;
  assert.match(body, /worth less than the price and fees\. Nothing was spent\./);
  assert.deepEqual(stack.payer("check", d.out.token_id).spent, 0);
  assert.equal((await c.request(`/${alias}`)).status, 404);
  // Still reserved: another requester cannot take the alias.
  const taken = await c.post({ url: DEST, alias }, { "cf-connecting-ip": `203.0.113.${++ip}` });
  assert.equal(taken.status, 409);
  assert.equal(stack.payer("redeem", d.out.token_id).received_sat, 4);
  console.log("underpaid: sent 5, merchant +0, token unspent and redeemed back by the payer");
});

test("wrong mint: reserved, and the foreign mint gets no connection", async () => {
  const connections = [];
  const foreign = createServer((s) => {
    connections.push(s.remoteAddress);
    s.destroy();
  });
  await new Promise((ok) => foreign.listen(0, "127.0.0.1", ok));
  try {
    const checkout = await reserve(`wm-${run}`);
    const d = await delta(() => stack.payer("foreign", checkout, `http://127.0.0.1:${foreign.address().port}`));
    assert.deepEqual([d.out.status, d.out.state], [200, "reserved"]);
    assert.deepEqual([d.merchant, d.owed], [0, 0]);
    assert.match((await c.request(new URL(checkout).pathname)).body, /Testnut mint only/);
    assert.deepEqual(connections, []);
  } finally {
    foreign.close();
  }
  console.log("wrong mint: 0 connections to the foreign mint, merchant +0");
});

test("replay after success: unchanged, no second settlement", async () => {
  assert.ok(tokens.exact, "needs the exact case");
  const same = await delta(() => stack.payer("repost", tokens.exact.checkout, tokens.exact.id));
  assert.equal(same.out.state, "active");
  assert.deepEqual([same.merchant, same.owed], [0, 0]);
  // The same spent token on a new order: refused, nothing settles.
  const checkout = await reserve(`rp-${run}`);
  const other = await delta(() => stack.payer("repost", checkout, tokens.exact.id));
  assert.equal(other.out.state, "reserved");
  assert.match((await c.request(new URL(checkout).pathname)).body, /already spent/);
  assert.deepEqual([other.merchant, other.owed], [0, 0]);
  console.log("replay: merchant +0 on the same order and on a new one");
});

test("expiry frees the alias; a token sent afterwards is not spent", async () => {
  const alias = `xp-${run}`;
  const checkout = await reserve(alias);
  // Time travel in D1 instead of a 10-minute wait.
  stack.tuck.sql(`UPDATE orders SET expires_at = 1 WHERE alias = '${alias}'`);
  assert.equal(await page(checkout), "expired");
  const d = await delta(() => stack.payer("pay", checkout, 11));
  assert.equal(d.out.state, "expired");
  assert.deepEqual([d.merchant, d.owed], [0, 0]);
  assert.equal(stack.payer("check", d.out.token_id).spent, 0);
  stack.payer("redeem", d.out.token_id);
  const again = await c.post({ url: DEST, alias }, { "cf-connecting-ip": `203.0.113.${++ip}` });
  assert.equal(again.status, 303, "the alias can be reserved again");
  console.log("expiry: expired, token unspent, alias reserved again");
});

test("wallet restart mid-swap: uncertain, then reconciled to one settlement", async () => {
  const alias = `cr-${run}`;
  const before = await stack.balance();
  const crashing = await stack.restartWallet("after-mint-accept");
  const checkout = await reserve(alias);
  const paid = stack.payer("pay", checkout, 16);
  assert.equal(paid.state, "uncertain");
  assert.equal(await crashing.exited, 70, "the wallet process died at the crash point");
  const logged = crashing.log().match(/change_sha256="?([0-9a-f]{64})/)?.[1];
  assert.ok(logged, "the crash logged the change hash");
  assert.equal((await c.request(`/${alias}`)).status, 404);

  await stack.restartWallet();
  assert.equal(await page(checkout), "active");
  const now = await stack.balance();
  assert.deepEqual([now.merchant_sat - before.merchant_sat, now.owed_sat - before.owed_sat], [10, 5]);
  // The recovered change is the token the mint signed before the crash.
  const claim = stack.payer("claim", checkout);
  assert.equal(claim.token_id, logged.slice(0, 16));
  assert.equal(stack.payer("check", paid.token_id).unspent, 0);
  // Reconciling again settles nothing more.
  assert.equal(await page(checkout), "active");
  assert.deepEqual(await stack.balance(), now);
  await redirects(alias, 1);
  // The payer redeems the recovered change, so the liability closes.
  assert.equal(stack.payer("redeem", claim.token_id).received_sat, 4);
  stack.payer("claim", checkout);
  assert.deepEqual(await stack.balance(), { ...now, owed_sat: now.owed_sat - 5 });
  console.log("restart: uncertain -> active, merchant +10, change identical after NUT-09, redeemed, owed back to 0");
});

test("final balance: three settlements, no change still owed", async () => {
  const b = await stack.balance();
  assert.deepEqual(b, { merchant_sat: 30, owed_sat: 0 });
  console.log(`merchant ${b.merchant_sat} sat, owed ${b.owed_sat} sat, payer ${stack.payer("balance").balance_sat} sat`);
});
