//! Wallet service against the live Testnut mint (PLAN.md §9 payment cases).
//! Each test funds its own disposable payer and merchant seed.

mod common;

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use cdk::nuts::CurrencyUnit;
use cdk::wallet::ReceiveOptions;
use common::*;
use serde_json::Value;
use wallet::service::{sha256_hex, Balance, CrashPoint, Service, ServiceError, SettleInput};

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
    assert_eq!(
        merchant(&svc).await,
        Balance {
            merchant_sat: 0,
            owed_sat: 0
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

#[tokio::test(flavor = "multi_thread")]
async fn seed_restore_excludes_owed_change_from_merchant_funds() {
    let dir = tempfile::tempdir().expect("tempdir");
    let payer = payer(dir.path()).await;
    fund(&payer, 32).await;
    let seed = random_seed();
    let state = dir.path().join("m");
    let svc = open(config(&state, &testnut()), seed).await;
    let (_, body) = settle(&router(&svc), &order_id(), &pay(&payer, 16).await, PRICE).await;
    assert_eq!(settled(&body), (16, 1, 5));
    drop(svc);

    // Lose the proof store, keep the order ledger, restore from the seed.
    let restored_dir = dir.path().join("restored");
    std::fs::create_dir_all(&restored_dir).unwrap();
    std::fs::copy(
        state.join("orders.sqlite"),
        restored_dir.join("orders.sqlite"),
    )
    .unwrap();
    let svc = open(config(&restored_dir, &testnut()), seed).await;
    let (found, after) = svc.restore_from_seed().await.expect("restore");
    assert_eq!(found, 15, "restore finds the kept 10 and the owed 5");
    assert_eq!(
        after,
        Balance {
            merchant_sat: 10,
            owed_sat: 5
        }
    );
    assert_eq!(
        balance(svc.wallet()).await,
        10,
        "owed change left the proof store"
    );
    println!("restore: found 15, merchant 10, owed 5");
}
