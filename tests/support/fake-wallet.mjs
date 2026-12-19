// A local stand-in for the wallet service (contract/wallet.v1.schema.json).
// The token's text picks the outcome, so a test states its case in the token:
//   cashuAexact, cashuAover (5 sat change), cashuAslow (exact after 400 ms),
//   cashuAunder, cashuAwrongmint, cashuAspent, cashuAoutage (failed results),
//   cashuAcrash (settles, then drops the connection),
//   cashuApending (pending until settleLater(orderId) or failLater(orderId)),
//   cashuAgarbage (200 with an off-contract body).
// GET /v1/orders/<id>/change answers cashuBchange_<id> for settled change;
// claimStates.set(<id>, "spent" | "expired") overrides that claim's state.
// offline = true drops every connection, as an unreachable wallet does.
// Like the real wallet, a settled order is stored under its order_id and a
// repeated settle returns the stored result without settling again.
import { createServer } from "node:http";

const FAILURES = {
  cashuAunder: "underpaid",
  cashuAwrongmint: "wrong_mint",
  cashuAspent: "already_spent",
  cashuAoutage: "mint_unavailable",
};

export async function startFakeWallet(secret) {
  const results = new Map(); // order_id -> stored OrderResult
  const wallet = { requests: [], settlements: new Map(), results, claimStates: new Map(), offline: false };

  function settled(req, change) {
    const n = (wallet.settlements.get(req.order_id) ?? 0) + 1;
    wallet.settlements.set(req.order_id, n);
    const result = {
      status: "settled", order_id: req.order_id, price_sat: req.price_sat,
      received_sat: req.price_sat + change, fee_sat: 0, change_sat: change,
      settled_at: 1_800_000_000,
    };
    results.set(req.order_id, result);
    return result;
  }

  function settle(req) {
    const stored = results.get(req.order_id);
    if (stored && stored.status !== "failed") return stored;
    const code = FAILURES[req.token];
    if (code) {
      const failed = { status: "failed", order_id: req.order_id, code, message: "The token was not spent." };
      if (code === "mint_unavailable") failed.retry_after_s = 30;
      return failed;
    }
    if (req.token === "cashuApending") {
      const pending = { status: "pending", order_id: req.order_id };
      results.set(req.order_id, pending);
      return pending;
    }
    return settled(req, req.token === "cashuAover" ? 5 : 0);
  }

  wallet.settleLater = (orderId) => settled({ order_id: orderId, price_sat: 10 }, 0);
  wallet.failLater = (orderId) => results.set(orderId, {
    status: "failed", order_id: orderId, code: "mint_unavailable", message: "The mint did not answer.",
  });

  const send = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    wallet.requests.push({ method: req.method, path: req.url, auth: req.headers.authorization, body });
    if (wallet.offline) return res.destroy();
    if (req.headers.authorization !== `Bearer ${secret}`) {
      return send(res, 401, { code: "unauthorized", message: "Bad bearer secret." });
    }
    if (req.method === "POST" && req.url === "/v1/settle") {
      if (body.token === "cashuAslow") await new Promise((r) => setTimeout(r, 400));
      const result = settle(body);
      if (body.token === "cashuAcrash") return res.destroy();
      if (body.token === "cashuAgarbage") return send(res, 200, { status: "paid", order_id: body.order_id });
      return send(res, 200, result);
    }
    // Like the real claim: the same change token on every call.
    const claim = req.method === "GET" && req.url.match(/^\/v1\/orders\/(ord_[0-9a-z]{26})\/change$/);
    if (claim) {
      const stored = results.get(claim[1]);
      if (stored?.status !== "settled") return send(res, 404, { code: "unknown_order", message: "No such order." });
      const some = stored.change_sat > 0;
      const state = wallet.claimStates.get(claim[1]) ?? (some ? "available" : "none");
      return send(res, 200, {
        order_id: claim[1], state, change_sat: stored.change_sat,
        token: state === "available" ? `cashuBchange_${claim[1]}` : null, expires_at: some ? 1_800_604_800 : null,
      });
    }
    const match = req.method === "GET" && req.url.match(/^\/v1\/orders\/(ord_[0-9a-z]{26})$/);
    if (match) {
      const stored = results.get(match[1]);
      return stored ? send(res, 200, stored) : send(res, 404, { code: "unknown_order", message: "No such order." });
    }
    return send(res, 404, { code: "invalid_request", message: "No such route." });
  });

  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  wallet.url = `http://127.0.0.1:${server.address().port}`;
  wallet.settleCount = () => [...wallet.settlements.values()].reduce((a, b) => a + b, 0);
  wallet.stop = () => new Promise((ok) => { server.closeAllConnections(); server.close(ok); });
  return wallet;
}
