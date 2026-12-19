# P0 feasibility: wallet settlement

**Decision:** each settlement is one CDK `receive`, then an offline `send` of the change. The receive asks the mint to split its outputs so the change already exists as exact proofs (`SplitTarget::Values`). The mint sees one swap, and the change leg has no fee and makes no network call. This is the receive-then-send default from [PLAN.md §9](../PLAN.md). It has the single-swap property, and it uses public API only. Code: `settle()` in `src/lib.rs`.

**The change does collide with the merchant's NUT-13 restore, and is held as a liability.** A restore from the seed brings unclaimed change back as merchant funds. `hold_owed_change()` reconciles this: it asks the mint (NUT-07) which change proofs are unspent and reserves them under the order id, so they are neither counted nor spent. The merchant knows the change secrets until the payer swaps them, so change is custodial until claimed, as PLAN.md §9 states.

## Result

`cargo test -p wallet --test feasibility -- --nocapture` (in `nix develop`) on `f9444c7`, 2026-12-19 00:02 UTC: 2 passed in 12.5 s against live Testnut.

| Step | Amounts (sat) |
|---|---|
| Payer funded from an auto-paid bolt11 quote | 64 |
| Payment 1: gross / receive fee / change / send fee / merchant kept | 16 / 1 / 5 / 0 / 10 |
| Payment 2: same columns | 13 / 1 / 2 / 0 / 10 |
| NUT-09 restore into a fresh DB, before the payer claims change | unspent 27 against 20 kept: the 7 sat of change collides |
| `hold_owed_change` on that restored wallet | held 7, spendable 20; a send of 21 fails |
| Payer redeems the change | 4 of 5, then 1 of 2 (1 sat fee each) |
| NUT-07 check of the change proofs | 3 of 3 spent |
| Restart: drop, reopen the same seed and DB | balance 20, same proof set |
| NUT-09 restore into a fresh DB, after the claims | unspent 20, spent 7; same proof set; `hold_owed_change` holds 0 |
| Restored wallet swaps every proof (counter reuse would fail here) | ok, fee 1 |

The guard test refuses a foreign-mint token, `usd` and `msat` tokens, and a garbled token. Two local TCP listeners stand in for the allowed and the foreign mint, and neither gets a connection. A control call (`fetch_mint_info`) then does connect, which shows that the check would catch one.

`cargo clippy --all-targets -- -D warnings` and `cargo fmt --check` are clean on the same SHA.

## Keeping restored change out of merchant funds

| Option | Pinned CDK support | Verdict |
|---|---|---|
| Separate counter range for change | Counters are per keyset only, and restore scans every keyset from counter 0 until a gap (`cdk-0.18.8/src/wallet/mod.rs:721`). Restore would still find a separate range. | Not supported |
| Second derived seed used only for change | Every swap output comes from the wallet's one seed (`wallet/swap/mod.rs:236,291,302`). A change seed needs a second wallet and a second swap: two mint calls and 1 more sat of fee. | Works, not clean |
| Owed change as a liability keyed by `order_id`, reconciled with NUT-07 | `check_proofs_spent` is NUT-07 (`wallet/proofs.rs:96`). `Wallet.localstore` is public (`wallet/mod.rs:153`), and its `reserve_proofs(ys, operation_id)` (`cdk-common-0.18.8/src/database/wallet/mod.rs:179`) moves proofs out of `Unspent`. `total_balance` counts `Unspent` only (`wallet/balance.rs:10-20`). Restore leaves stored proofs untouched (`wallet/mod.rs:850-858`), so the hold survives a second restore. | **Chosen** |

P1 stores each order's change proofs (or their Ys) with the order. After any restore it runs `hold_owed_change` per open order. Change spent per NUT-07 is not held; change still unspent at TTL end may be released to the merchant.

## Evidence from the pinned source

Pins: `cdk` and `cdk-sqlite` =0.18.8, `axum` =0.8.9, `tokio` =1.54.2; dev: `bip39` =2.2.2, `tempfile` =3.27.0. Paths are inside the crates.io sources.

| Question | Finding | Source |
|---|---|---|
| Single split swap of the payer's proofs | Not usable. `Wallet::swap` reserves its inputs in the local DB and fails with `ProofNotUnspent` unless every input is already stored as unspent. The payer's proofs are not stored. `swap_no_reserve` is `pub(crate)`. | `cdk-0.18.8/src/wallet/swap/mod.rs:39,145`; `cdk-sql-common-0.18.8/src/wallet/mod.rs:1619-1654` |
| Receive API | `receive(&str, ReceiveOptions) -> Amount` returns the net amount after the input fee. `ReceiveOptions.amount_split_target` sets the output split. | `cdk-0.18.8/src/wallet/receive/mod.rs:74`; `cdk-common-0.18.8/src/wallet/mod.rs:535` |
| Split target | `SplitTarget::Values(v)` emits exactly `v`, and the remainder is split by default. | `cashu-0.18.8/src/amount.rs:278-296` |
| Send API | `prepare_send(amount, SendOptions)` then `confirm`. With exact proofs, no swap happens. `SendKind::OfflineExact` fails instead of swapping. | `cdk-0.18.8/src/wallet/send/saga/mod.rs:568-572`; `send/saga/mod.rs:852` |
| Collision with NUT-13 restore | Both shapes derive every output, change included, from the merchant's seed. A restore therefore counts unclaimed change as merchant funds (27 above), and the count drops once the payer redeems the change (20 above). There is no counter collision: the restored wallet swapped cleanly. | `cdk-0.18.8/src/wallet/swap/mod.rs:236,291,302`; restore skips already-stored proofs at `wallet/mod.rs:850-858` |
| Seed API | `Wallet::new(mint, unit, store, seed: [u8; 64], target_proof_count)` or `WalletBuilder::seed`. CDK does not re-export BIP39, so the test uses `bip39` `Mnemonic::to_seed("")`. | `cdk-0.18.8/src/wallet/mod.rs:295`; `wallet/builder.rs:164` |
| Input fees | `get_proofs_fee(&Proofs)` returns `ProofsFeeBreakdown { total, .. }`, which is `ceil(sum(input_fee_ppk) / 1000)` per transaction. `PreparedSend::fee()` = swap fee + send fee. | `cdk-0.18.8/src/wallet/mod.rs:426`; `src/fees.rs:23-48`; `send/mod.rs:82` |
| CDK's own mint check | Runs after `token_proofs`, which can fetch keysets from the wallet's mint. The unit check comes first. Tuck's `check_token` runs before any of this. | `cdk-0.18.8/src/wallet/receive/mod.rs:83,85,91` |

## Testnut, fetched 2026-12-18 23:50 UTC

URL `https://testnut.cashu.space`. The `/v1/info` name is "Testnut mint", version `cdk-mintd/0.18.7`. It advertises NUTs 4, 5, 7, 8, 9, 10, 11, 12, 14, 15, 17, 19, 20 and 29, and its bolt11 `sat` limits are 1 to 500000.

| Keyset id | Unit | Active | `input_fee_ppk` |
|---|---|---|---|
| `017bc604aaa08e9b58804bdd552286f15d75ebdaa3d1bccc2a52fc7406b4040fda` | sat | yes | 100 |
| `010eca897fd3b9d496c4ef28de870727ef616cb0a05404035c65cf5cc6fa879504` | usd | yes | 100 |
| `013d5b4d13ec4f3c8bddcaeab070975ef231a58f4a1035045f63f9039b4e26d080` | msat | yes | 100 |

Denominations are powers of two from 1 to 2^31. At 100 ppk, a swap of 1 to 10 inputs costs 1 sat.

## Open risks

- **The hold depends on the order ledger.** The wallet service stores each order's change Ys and reapplies `hold_owed_change` after a restore. If the ledger is lost, restored change is indistinguishable from merchant funds.
- **The online-send fallback is untested.** It runs only if the fee moves between the pre-check and the receive.
- **The payer pays 1 sat to redeem change.** With `include_fee` off, change of 1 sat is worth 0 to the payer. Whether the merchant should prepay that fee is open (PLAN.md §13 Q6).
- **The pre-swap `Underpaid` check** is covered by `underpaid_and_invalid_leave_the_token_unspent` in `cargo test -p wallet --test service_live` on `5c6fa9b`.
- **The x86_64-darwin dev shell evaluates (Rust 1.95; locked MSRV 1.89) but has not been built.** _(pending: build on an Intel Mac)_
- **Testnut is a shared test mint.** Its keysets and fees can change, and the live test depends on its uptime.
