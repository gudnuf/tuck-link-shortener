# Workers feasibility probe: wallet and bot

**Verdict: port.** CDK 0.18.8 and nostr 0.45.11 build for `wasm32-unknown-unknown` and run in a Durable Object under local `wrangler dev`. No blocker was found. The cost is one storage adapter (51 methods) and three fixes, all listed below. Nothing was deployed.

## What builds and runs

Probe: [`wasm-probe/`](wasm-probe/) on `d0deac9`, workers-rs 0.9.0, worker-build 0.9.0, wrangler 4.176.0.

| Check | Command | Result |
|---|---|---|
| cdk (wallet) + nostr compile | `cargo build --target wasm32-unknown-unknown` | `Finished` in 41.6 s |
| DO bundle | `worker-build --release` | `Done`; wasm 2,583,127 bytes, 1,670,002 gzipped |
| NUT-13 secret, NIP-06 key, NIP-17 wrap and unwrap, DO SQLite insert | `curl localhost:8931/` under `wrangler dev` | 200, rumor `"probe"` recovered |
| CDK's stock `HttpClient::get_mint_info` against Testnut | `curl /mint-info` | 200, `Some("Testnut mint")` |
| Bot tick: WebSocket, `REQ since now-60`, read to EOSE, close | `curl /relay` (relay.damus.io) | 200, 3 events before EOSE |

## Blockers hit, and the fix for each

1. **Apple clang has no wasm32 backend.** `ring` and `secp256k1-sys` failed with `No available targets are compatible with triple "wasm32-unknown-unknown"`. Fix: `CC_wasm32_unknown_unknown` pointing at nixpkgs `llvmPackages.clang-unwrapped` (21.1.8), `AR_wasm32_unknown_unknown` at `llvm-ar`. Add both to the flake dev shell.
2. **CDK's wasm transport sends `redirect: "error"`.** workerd threw `Invalid redirect value`. Fix: `compatibility_flags = ["fetch_redirect_error"]`. No connector swap needed. The seam exists if wanted: `HttpClient::with_transport` takes any `cdk_http_client::Transport` (6 methods).
3. **nostr's clock is a null function on wasm32.** `Timestamp::now()` trapped with `RuntimeError: null function` inside `universal-time`. Fix: `define_time_provider!` over `worker::Date::now()` (20 lines in the probe).

getrandom needed nothing beyond the `wasm_js` feature CDK already sets. NIP-17 sending needs nostr's `os-rng` feature, which also built.

## Size of the wallet port

- `cdk_common::database::wallet::Database`: **51 async methods**, `?Send` on wasm32. `Wallet::new` still wants `Arc<dyn WalletDatabase + Send + Sync>`, so the DO-backed impl is wrapped in `worker::send::SendWrapper` (sound on single-threaded wasm).
- Reusing `cdk-sql-common` (2,379 lines, generic over a 5-method executor) is the shorter path, but its transactions issue SQL `BEGIN`, and DO SQLite refuses: `curl /begin` returned "please use the state.storage.transaction() or state.storage.transactionSync() APIs". Its pool also calls `tokio::time::timeout`. A direct 51-method impl on `SqlStorage` avoids both.
- `cdk-common`'s `test` feature ships a wallet-database conformance suite; run it against the DO impl.

## Estimate

| Work | Effort |
|---|---|
| DO `Database` impl, schema, conformance suite | 2 to 3 days |
| DO wallet: service binding from the Python Worker, alarm sweep, settle/hold logic moved from `wallet/` | 2 days |
| Bot as alarm tick with a stored `since` cursor | 1 day |
| Flake, CI wasm build, preview env | 0.5 day |

About 6 days. _(pending: a full `Wallet` link and real receive/send in workerd; bundle size with all wallet code linked, against the 3 MB free and 10 MB paid limits)_

## Recommendation

Port, in this order: bot tick first (smallest, proven end to end above), then the wallet DO. Keep the Tunnel fallback until a Testnut receive settles inside workerd. A TypeScript bot is not needed: the Rust `nostr` crate ran NIP-17 and a relay poll in the probe.
