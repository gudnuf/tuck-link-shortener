//! Wallet service against the live Testnut mint (PLAN.md §9 payment cases).
//! Each test funds its own disposable payer and merchant seed.

mod common;

use std::sync::atomic::{AtomicI64, Ordering::SeqCst};
use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use cdk::nuts::CurrencyUnit;
use cdk::wallet::ReceiveOptions;
use common::*;
use serde_json::Value;
use wallet::service::{
    sha256_hex, Balance, Clock, CrashPoint, Service, ServiceError, SettleInput, Swept,
};

fn settled(body: &Value) -> (u64, u64, u64) {
    assert_eq!(body["status"], "settled", "{body}");
    let n = |k: &str| body[k].as_u64().expect(k);
    let (received, fee, change) = (n("received_sat"), n("fee_sat"), n("change_sat"));
    assert_eq!(received, n("price_sat") + fee + change, "exact invariant");
    (received, fee, change)
}

fn input(order: &str, token: &str) -> SettleInput {
    SettleInput {
        order_id: order.into(),
        token: wallet::redact::Redacted::new(token),
        price_sat: PRICE,
    }
}

async fn merchant(svc: &Arc<Service>) -> Balance {
    svc.balance().await.expect("balance")
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn exact_overpaid_replay_conflict_spent_and_change_claims() {
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 64).await;
    let svc = open(config(&dir.path().join("m"), &testnut()), random_seed()).await;
    let app = router(&svc);

    // Exact: 11 sat as 8+2+1 costs a 1 sat input fee, leaving the price.
    let exact = order_id();
    let token = pay(&payer, 11).await;
    let (status, body) = settle(&app, &exact, &token, PRICE).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(settled(&body), (11, 1, 0));
    let (_, claim) = get(&app, &format!("/v1/orders/{exact}/change")).await;
    assert_eq!(
        (claim["state"].as_str(), claim["change_sat"].as_u64()),
        (Some("none"), Some(0))
    );
    assert!(claim["token"].is_null() && claim["expires_at"].is_null());
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 10,
            owed_sat: 0
        }
    );
    println!("exact: received 11, fee 1, change 0, merchant 10");

    // Overpaid: one 16 sat proof, fee 1, change 5.
    let over = order_id();
    let token = pay(&payer, 16).await;
    let (_, first) = settle(&app, &over, &token, PRICE).await;
    assert_eq!(settled(&first), (16, 1, 5));
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 20,
            owed_sat: 5
        }
    );

    // Replay after success: the stored result, no second settlement.
    let (status, replay) = settle(&app, &over, &token, PRICE).await;
    assert_eq!((status, &replay), (StatusCode::OK, &first));
    let (_, by_get) = get(&app, &format!("/v1/orders/{over}")).await;
    assert_eq!(by_get, first);
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 20,
            owed_sat: 5
        }
    );

    // Same order, another token: conflict.
    let (status, body) = settle(&app, &over, &pay(&payer, 12).await, PRICE).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (StatusCode::CONFLICT, Some("order_conflict"))
    );

    // The spent token on a new order: already_spent, nothing settled.
    let (_, body) = settle(&app, &order_id(), &token, PRICE).await;
    assert_eq!(
        (body["status"].as_str(), body["code"].as_str()),
        (Some("failed"), Some("already_spent"))
    );
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 20,
            owed_sat: 5
        }
    );
    println!("overpaid: received 16, fee 1, change 5; replay identical; conflict 409; respend already_spent");

    // Claiming twice returns the same token.
    let path = format!("/v1/orders/{over}/change");
    let (_, c1) = get(&app, &path).await;
    let (_, c2) = get(&app, &path).await;
    assert_eq!(c1["state"], "available");
    assert_eq!(c1["change_sat"], 5);
    let window = c1["expires_at"].as_i64().unwrap() - wallet::service::now();
    assert!(
        (6 * 86400..=7 * 86400).contains(&window),
        "7-day claim window"
    );
    assert_eq!(c1, c2, "same claim twice");

    // The payer redeems it; the next claim reports it spent and purged.
    let before = balance(&payer).await;
    let got = payer
        .receive(c1["token"].as_str().unwrap(), ReceiveOptions::default())
        .await
        .expect("payer redeems change")
        .to_u64();
    assert_eq!(balance(&payer).await, before + got);
    let (_, c3) = get(&app, &path).await;
    assert_eq!(
        (c3["state"].as_str(), c3["change_sat"].as_u64()),
        (Some("spent"), Some(5))
    );
    assert!(c3["token"].is_null());
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 20,
            owed_sat: 0
        }
    );
    println!("change: same token twice; payer redeemed {got} of 5; claim then reports spent");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn underpaid_and_invalid_leave_the_token_unspent() {
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 32).await;
    let svc = open(config(&dir.path().join("m"), &testnut()), random_seed()).await;
    let app = router(&svc);

    // 10 sat as 8+2 nets 9 after the fee.
    let token = pay(&payer, 10).await;
    let (_, body) = settle(&app, &order_id(), &token, PRICE).await;
    assert_eq!(
        (body["status"].as_str(), body["code"].as_str()),
        (Some("failed"), Some("underpaid"))
    );
    let back = payer
        .receive(&token, ReceiveOptions::default())
        .await
        .expect("underpaid token is still the payer's")
        .to_u64();
    println!("underpaid: failed, payer took back {back} of 10");

    // Real keyset, forged signatures: the mint refuses the swap.
    let (_, body) = settle(
        &app,
        &order_id(),
        &fake_token(&testnut(), CurrencyUnit::Sat),
        PRICE,
    )
    .await;
    assert_eq!(
        (body["status"].as_str(), body["code"].as_str()),
        (Some("failed"), Some("invalid_token"))
    );
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 0,
            owed_sat: 0
        }
    );
    println!("forged proofs: failed invalid_token, merchant 0");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn simultaneous_double_submit_settles_once() {
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 32).await;
    let svc = open(config(&dir.path().join("m"), &testnut()), random_seed()).await;
    let app = router(&svc);
    let order = order_id();
    let token = pay(&payer, 16).await;
    let (a, b) = tokio::join!(
        settle(&app, &order, &token, PRICE),
        settle(&app, &order, &token, PRICE)
    );
    assert_eq!((a.0, b.0), (StatusCode::OK, StatusCode::OK));
    assert_eq!(settled(&a.1), (16, 1, 5));
    assert_eq!(a.1, b.1, "both callers see the one settlement");
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 10,
            owed_sat: 5
        }
    );
    println!("double submit: two identical settled results, merchant 10");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn crash_after_mint_accepts_recovers_identical_change_via_nut09() {
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 32).await;
    let seed = random_seed();
    let state = dir.path().join("m");
    let order = order_id();
    let token = pay(&payer, 16).await;

    let mut cfg = config(&state, &testnut());
    cfg.crash_at = Some(CrashPoint::AfterMintAccept);
    let svc = open(cfg, seed).await;
    match svc.settle(&input(&order, &token)).await {
        Err(ServiceError::Crashed(CrashPoint::AfterMintAccept)) => {}
        other => panic!("expected the crash hook, got {other:?}"),
    }
    let lost = svc
        .crash_change_hash
        .lock()
        .unwrap()
        .clone()
        .expect("change computed");
    // The obligation was recorded with the swap, before the mint answered.
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 0,
            owed_sat: 5
        }
    );
    drop(svc);

    // Restart on the same state: the record is stuck mid-swap.
    let svc = open(config(&state, &testnut()), seed).await;
    let app = router(&svc);
    let (_, body) = get(&app, &format!("/v1/orders/{order}")).await;
    assert_eq!(settled(&body), (16, 1, 5));
    let (_, claim) = get(&app, &format!("/v1/orders/{order}/change")).await;
    assert_eq!(claim["state"], "available");
    assert_eq!(
        sha256_hex(claim["token"].as_str().unwrap()),
        lost,
        "identical change token"
    );
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 10,
            owed_sat: 5
        }
    );
    // A settle replay after recovery returns the same result.
    let (_, replay) = settle(&app, &order, &token, PRICE).await;
    assert_eq!(replay, body);
    let got = payer
        .receive(claim["token"].as_str().unwrap(), ReceiveOptions::default())
        .await
        .expect("recovered change redeems")
        .to_u64();
    println!(
        "crash after accept: recovered via NUT-09, same change hash, payer redeemed {got} of 5"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn outage_mid_swap_is_pending_then_reconciles_to_failed_unspent() {
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 32).await;
    let seed = random_seed();
    let state = dir.path().join("m");
    let order = order_id();
    let token = pay(&payer, 16).await;

    // Outputs persisted, swap never sent.
    let mut cfg = config(&state, &testnut());
    cfg.crash_at = Some(CrashPoint::AfterPersist);
    let svc = open(cfg, seed).await;
    assert!(matches!(
        svc.settle(&input(&order, &token)).await,
        Err(ServiceError::Crashed(CrashPoint::AfterPersist))
    ));
    drop(svc);

    // The mint is unreachable: the outcome is unknown, so pending.
    let (l, down) = listener();
    drop(l);
    let mut cfg = config(&state, &down);
    cfg.net_timeout = Duration::from_secs(2);
    let svc = open(cfg, seed).await;
    let app = router(&svc);
    let (_, body) = get(&app, &format!("/v1/orders/{order}")).await;
    assert_eq!(body["status"], "pending");
    let (_, body) = settle(&app, &order, &token, PRICE).await;
    assert_eq!(body["status"], "pending", "settle replay is pending too");
    let (status, body) = get(&app, &format!("/v1/orders/{order}/change")).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (StatusCode::CONFLICT, Some("order_conflict"))
    );
    drop((app, svc));

    // Inside the grace window an unsigned, unspent swap stays pending.
    let svc = open(config(&state, &testnut()), seed).await;
    let (_, body) = get(&router(&svc), &format!("/v1/orders/{order}")).await;
    assert_eq!(body["status"], "pending");
    drop(svc);

    // The mint is back and the grace has passed: NUT-09 finds no signed
    // outputs and NUT-07 says the inputs are unspent, so it failed.
    let mut cfg = config(&state, &testnut());
    cfg.reconcile_grace = Duration::ZERO;
    let svc = open(cfg, seed).await;
    let (_, body) = get(&router(&svc), &format!("/v1/orders/{order}")).await;
    assert_eq!(
        (body["status"].as_str(), body["code"].as_str()),
        (Some("failed"), Some("mint_unavailable"))
    );
    let back = payer
        .receive(&token, ReceiveOptions::default())
        .await
        .expect("token is still the payer's")
        .to_u64();
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 0,
            owed_sat: 0
        }
    );
    println!("outage mid-swap: pending, pending, then failed; payer took back {back} of 16");
}

/// Loses the proof store, keeps the order ledger, and restores from the seed
/// into a fresh CDK database.
async fn restore_fresh(
    dir: &std::path::Path,
    state: &std::path::Path,
    seed: [u8; 64],
) -> Arc<Service> {
    let fresh = dir.join("restored");
    std::fs::create_dir_all(&fresh).unwrap();
    std::fs::copy(state.join("orders.sqlite"), fresh.join("orders.sqlite")).unwrap();
    open(config(&fresh, &testnut()), seed).await
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn seed_restore_holds_owed_change_so_spendable_equals_net() {
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 32).await;
    let seed = random_seed();
    let state = dir.path().join("m");
    let order = order_id();
    let svc = open(config(&state, &testnut()), seed).await;
    let (_, body) = settle(&router(&svc), &order, &pay(&payer, 16).await, PRICE).await;
    assert_eq!(settled(&body), (16, 1, 5));
    drop(svc);

    let svc = restore_fresh(dir.path(), &state, seed).await;
    let r = svc.restore_from_seed().await.expect("restore");
    assert_eq!(r.found_sat, 15, "restore finds the kept 10 and the owed 5");
    assert_eq!(r.held_sat, 5, "the ledger's change Ys are held again");
    let net = Balance {
        merchant_sat: 10,
        owed_sat: 5,
    };
    assert_eq!(r.balance, net);
    assert_eq!(balance(svc.wallet()).await, 10, "spendable equals the net");
    assert!(
        svc.wallet()
            .prepare_send(cdk::Amount::from(11), cdk::wallet::SendOptions::default())
            .await
            .is_err(),
        "held change cannot be spent"
    );
    // Holding again, or restoring again, changes nothing.
    assert_eq!(svc.hold_obligations().await.expect("hold"), 0);
    let again = svc.restore_from_seed().await.expect("second restore");
    assert_eq!((again.held_sat, again.balance), (0, net));
    assert_eq!(balance(svc.wallet()).await, 10);

    // The payer redeems the change; the claim closes the obligation and
    // drops the held proofs.
    let app = router(&svc);
    let (_, claim) = get(&app, &format!("/v1/orders/{order}/change")).await;
    assert_eq!(claim["state"], "available");
    payer
        .receive(claim["token"].as_str().unwrap(), ReceiveOptions::default())
        .await
        .expect("payer redeems change");
    let (_, claim) = get(&app, &format!("/v1/orders/{order}/change")).await;
    assert_eq!(claim["state"], "spent");
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 10,
            owed_sat: 0
        }
    );
    assert!(svc.wallet().get_reserved_proofs().await.unwrap().is_empty());
    assert_eq!(balance(svc.wallet()).await, 10);
    println!("restore: found 15, held 5, spendable 10; idempotent; hold dropped after redeem");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn seed_restore_mid_swap_holds_change_from_the_pre_swap_record() {
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 32).await;
    let seed = random_seed();
    let state = dir.path().join("m");
    let order = order_id();
    let token = pay(&payer, 16).await;
    let mut cfg = config(&state, &testnut());
    cfg.crash_at = Some(CrashPoint::AfterMintAccept);
    let svc = open(cfg, seed).await;
    assert!(svc.settle(&input(&order, &token)).await.is_err());
    let lost = svc
        .crash_change_hash
        .lock()
        .unwrap()
        .clone()
        .expect("change computed");
    drop(svc);

    // The mint signed, the ledger still says swapping, and the proof store
    // is lost. The change Ys written with the swap record are enough to hold.
    let svc = restore_fresh(dir.path(), &state, seed).await;
    let r = svc.restore_from_seed().await.expect("restore");
    assert_eq!((r.found_sat, r.held_sat), (15, 5));
    assert_eq!(balance(svc.wallet()).await, 10, "spendable equals the net");

    // Reconciling then settles it with the same change token.
    let app = router(&svc);
    let (_, body) = get(&app, &format!("/v1/orders/{order}")).await;
    assert_eq!(settled(&body), (16, 1, 5));
    let (_, claim) = get(&app, &format!("/v1/orders/{order}/change")).await;
    assert_eq!(sha256_hex(claim["token"].as_str().unwrap()), lost);
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 10,
            owed_sat: 5
        }
    );
    assert_eq!(balance(svc.wallet()).await, 10);
    println!("restore mid-swap: found 15, held 5, spendable 10; reconciled with the same change");
}

/// PLAN.md §9: change still unclaimed 7 days after settlement goes back to
/// the merchant. The clock is injected, so the window passes without waiting.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn unclaimed_change_is_swept_after_seven_days() {
    const WEEK: i64 = 7 * 86400;
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 64).await;
    let t0 = wallet::service::now();
    let clock = Arc::new(AtomicI64::new(t0));
    let mut cfg = config(&dir.path().join("m"), &testnut());
    cfg.clock = Clock::new({
        let clock = clock.clone();
        move || clock.load(SeqCst)
    });
    let svc = open(cfg, random_seed()).await;
    let app = router(&svc);

    // Three overpaid orders, 5 sat change each: one never claimed, one
    // claimed just before the deadline, one claimed and redeemed in time.
    let (unclaimed, late, redeemed) = (order_id(), order_id(), order_id());
    for order in [&unclaimed, &late, &redeemed] {
        let (_, body) = settle(&app, order, &pay(&payer, 16).await, PRICE).await;
        assert_eq!(settled(&body), (16, 1, 5));
    }
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 30,
            owed_sat: 15
        }
    );

    // One second before the deadline nothing is swept and a claim works.
    clock.store(t0 + WEEK - 1, SeqCst);
    assert_eq!(svc.sweep_expired().await.unwrap(), Swept::default());
    let (_, c) = get(&app, &format!("/v1/orders/{late}/change")).await;
    assert_eq!(c["state"], "available");
    assert_eq!(c["expires_at"], t0 + WEEK);
    assert!(c["token"].is_string());
    let (_, c) = get(&app, &format!("/v1/orders/{redeemed}/change")).await;
    payer
        .receive(c["token"].as_str().unwrap(), ReceiveOptions::default())
        .await
        .expect("payer redeems change before the deadline");

    // At the deadline: the two unredeemed changes become merchant funds,
    // less the 1 sat input fee on each sweep swap, and nothing is owed.
    clock.store(t0 + WEEK, SeqCst);
    assert_eq!(
        svc.sweep_expired().await.unwrap(),
        Swept {
            swept: 2,
            swept_sat: 8,
            redeemed: 1
        }
    );
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 38,
            owed_sat: 0
        }
    );

    // A claim after the sweep says so plainly and carries no token.
    for order in [&unclaimed, &late] {
        let (status, c) = get(&app, &format!("/v1/orders/{order}/change")).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            (c["state"].as_str(), c["change_sat"].as_u64()),
            (Some("expired"), Some(5))
        );
        assert!(c["token"].is_null());
    }
    let (_, c) = get(&app, &format!("/v1/orders/{redeemed}/change")).await;
    assert_eq!(c["state"], "spent");

    // Sweeping again finds nothing.
    assert_eq!(svc.sweep_expired().await.unwrap(), Swept::default());
    assert_eq!(merchant(&svc).await.merchant_sat, 38);
    println!("sweep: 2 expired changes swept for 8 sat, 1 redeemed in time, owed 0");
}

/// Settles one overpaid order (5 sat change), then crashes the first sweep
/// at `point`. A restart on the same state and seed must finish that sweep:
/// the merchant keeps the swept value and owes nothing.
async fn sweep_crash_recovers(point: CrashPoint) {
    const WEEK: i64 = 7 * 86400;
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 32).await;
    let seed = random_seed();
    let state = dir.path().join("m");
    let t0 = wallet::service::now();
    let clock = Arc::new(AtomicI64::new(t0));
    let cfg = |crash: Option<CrashPoint>| {
        let mut cfg = config(&state, &testnut());
        cfg.clock = Clock::new({
            let clock = clock.clone();
            move || clock.load(SeqCst)
        });
        cfg.crash_at = crash;
        cfg
    };

    let svc = open(cfg(Some(point)), seed).await;
    let order = order_id();
    let (_, body) = settle(&router(&svc), &order, &pay(&payer, 16).await, PRICE).await;
    assert_eq!(settled(&body), (16, 1, 5));
    clock.store(t0 + WEEK, SeqCst);
    match svc.sweep_expired().await {
        Err(ServiceError::Crashed(p)) if p == point => {}
        other => panic!("expected the {point:?} crash, got {other:?}"),
    }
    // Nothing is recorded as swept yet: the change is still owed.
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 10,
            owed_sat: 5
        }
    );
    drop(svc);

    // Restart. The first pass finishes the planned sweep. Treating the
    // signed change as redeemed by the payer would leave merchant 10.
    let svc = open(cfg(None), seed).await;
    assert_eq!(
        svc.sweep_expired().await.unwrap(),
        Swept {
            swept: 1,
            swept_sat: 4,
            redeemed: 0
        }
    );
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 14,
            owed_sat: 0
        }
    );
    let (_, claim) = get(&router(&svc), &format!("/v1/orders/{order}/change")).await;
    assert_eq!(claim["state"], "expired");
    assert!(claim["token"].is_null());
    // The swept proofs are real: the merchant can spend all 14 sat.
    assert_eq!(
        svc.wallet()
            .total_balance()
            .await
            .expect("merchant balance")
            .to_u64(),
        14
    );
    assert_eq!(svc.sweep_expired().await.unwrap(), Swept::default());
    println!("sweep crash at {point:?}: restart swept 4 sat, merchant 14, owed 0");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn crash_after_the_sweep_swap_recovers_the_swept_proofs_via_nut09() {
    sweep_crash_recovers(CrashPoint::AfterSweepSwap).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn crash_before_the_sweep_swap_is_sent_retries_it() {
    sweep_crash_recovers(CrashPoint::AfterSweepPersist).await;
}
