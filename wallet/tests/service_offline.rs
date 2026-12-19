//! Wallet service tests that need no mint: auth, request validation, the
//! pre-network guard, mint outage before the swap, and log redaction.

mod common;

use std::collections::BTreeMap;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::http::StatusCode;
use cdk::mint_url::MintUrl;
use cdk::nuts::{CurrencyUnit, Id, Keys, Proof, SecretKey, Token};
use cdk::secret::Secret;
use cdk::Amount;
use common::*;
use serde_json::json;
use wallet::redact::Redacted;
use wallet::service::{Config, SettleInput};
use wallet::store::{Change, ChangeStatus, Plan, Store, SweepPlan};

#[tokio::test]
async fn every_route_requires_the_bearer_secret() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (_l, mint) = listener();
    let app = router(&open(config(dir.path(), &mint), random_seed()).await);
    let order = order_id();
    let routes = [
        ("POST", "/v1/settle".to_string()),
        ("GET", format!("/v1/orders/{order}")),
        ("GET", format!("/v1/orders/{order}/change")),
        ("GET", "/v1/balance".to_string()),
        ("GET", "/no/such/route".to_string()),
    ];
    let wrong = [
        None,
        Some(String::new()),
        Some(format!("bearer {SECRET}")),
        Some(format!("Basic {SECRET}")),
        Some(format!("Bearer {SECRET}x")),
        Some("Bearer ".to_string() + &SECRET[..SECRET.len() - 1]),
    ];
    let mut checked = 0;
    for (method, path) in &routes {
        for auth in &wrong {
            let (status, body) = call(&app, method, path, auth.as_deref(), None).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {path}");
            assert_eq!(body["code"], "unauthorized");
            checked += 1;
        }
    }
    println!("401 unauthorized on {checked} requests");

    // The right secret gets past auth.
    let (status, body) = get(&app, &format!("/v1/orders/{order}")).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("unknown_order"))
    );
    let (status, body) = get(&app, &format!("/v1/orders/{order}/change")).await;
    assert_eq!(
        (status, body["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("unknown_order"))
    );
    // A fresh wallet holds nothing and owes nothing.
    let (status, body) = get(&app, "/v1/balance").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, serde_json::json!({"merchant_sat": 0, "owed_sat": 0}));
}

#[tokio::test]
async fn requests_are_validated_against_the_contract() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (l, mint) = listener();
    let app = router(&open(config(dir.path(), &mint), random_seed()).await);
    let token = fake_token(&mint, CurrencyUnit::Sat);
    let bad = [
        json!({ "order_id": order_id(), "token": token, "price_sat": 10, "extra": 1 }),
        json!({ "order_id": "ord_SHOUT", "token": token, "price_sat": 10 }),
        json!({ "order_id": order_id(), "token": "not-cashu", "price_sat": 10 }),
        json!({ "order_id": order_id(), "token": token, "price_sat": 0 }),
        json!({ "order_id": order_id(), "token": token, "price_sat": 100001 }),
        json!({ "order_id": order_id(), "price_sat": 10 }),
        json!([1, 2]),
    ];
    for body in bad {
        let (status, resp) = call(&app, "POST", "/v1/settle", Some(&bearer()), Some(body)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(resp["code"], "invalid_request");
        assert!(
            !resp["message"].as_str().unwrap().contains(&token[6..]),
            "no token in errors"
        );
    }
    let (status, resp) = get(&app, "/v1/orders/ord_TOO-SHORT").await;
    assert_eq!(
        (status, resp["code"].as_str()),
        (StatusCode::BAD_REQUEST, Some("invalid_request"))
    );
    assert!(untouched(&l), "no mint call for a rejected request");
}

#[tokio::test]
async fn wrong_mint_unit_or_garbled_token_fails_before_any_network_call() {
    let dir = tempfile::tempdir().expect("tempdir");
    let (allowed_l, allowed) = listener();
    let (foreign_l, foreign) = listener();
    let app = router(&open(config(dir.path(), &allowed), random_seed()).await);
    let cases = [
        (fake_token(&foreign, CurrencyUnit::Sat), "wrong_mint"),
        (
            fake_token(
                &MintUrl::from_str("https://mint.example").unwrap(),
                CurrencyUnit::Sat,
            ),
            "wrong_mint",
        ),
        (fake_token(&allowed, CurrencyUnit::Usd), "wrong_unit"),
        (fake_token(&allowed, CurrencyUnit::Msat), "wrong_unit"),
        ("cashuBnot-a-token".to_string(), "invalid_token"),
    ];
    // One order, paid again after each failure: a failed order is retryable
    // with a different token, so none of these is an order_conflict.
    let order = order_id();
    for (token, code) in &cases {
        let (status, body) = settle(&app, &order, token, PRICE).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            (body["status"].as_str(), body["code"].as_str()),
            (Some("failed"), Some(*code))
        );
        assert!(body.get("retry_after_s").is_none());
        let (_, stored) = get(&app, &format!("/v1/orders/{order}")).await;
        assert_eq!(stored, body, "GET returns the stored failure");
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(untouched(&allowed_l), "allowed mint contacted");
    assert!(untouched(&foreign_l), "foreign mint contacted");
    println!("{} guard cases failed with no connection", cases.len());
}

#[tokio::test]
async fn mint_outage_before_the_swap_fails_with_retry_and_no_record() {
    let dir = tempfile::tempdir().expect("tempdir");
    // A closed port refuses at once; a non-routable address hangs until the
    // timeout. Both mean the mint never saw the token.
    let closed = {
        let (l, url) = listener();
        drop(l);
        url
    };
    let unroutable = MintUrl::from_str("http://10.255.255.1:9").unwrap();
    for mint in [closed, unroutable] {
        let mut cfg: Config = config(
            &dir.path().join(mint.to_string().replace([':', '/'], "_")),
            &mint,
        );
        cfg.net_timeout = Duration::from_secs(2);
        let app = router(&open(cfg, random_seed()).await);
        let order = order_id();
        let started = std::time::Instant::now();
        let (status, body) =
            settle(&app, &order, &fake_token(&mint, CurrencyUnit::Sat), PRICE).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["status"], "failed");
        assert_eq!(body["code"], "mint_unavailable");
        assert_eq!(body["retry_after_s"], 30);
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "bounded by the timeout"
        );
        println!(
            "outage: mint_unavailable in {} ms",
            started.elapsed().as_millis()
        );
    }
}

#[test]
fn debug_output_redacts_tokens_and_secrets() {
    let token = fake_token(&testnut(), CurrencyUnit::Sat);
    let input = SettleInput {
        order_id: order_id(),
        token: Redacted::new(token.clone()),
        price_sat: PRICE,
    };
    let shown = format!("{input:?} {:?}", Redacted::new(SECRET));
    assert!(shown.contains("<redacted>"));
    assert!(!shown.contains(&token) && !shown.contains(SECRET));

    // A stored change token stays hidden when a record is logged.
    let dir = tempfile::tempdir().expect("tempdir");
    let store = Store::open(&dir.path().join("orders.sqlite")).expect("store");
    let plan = Plan {
        keyset_id: "00".into(),
        counter_start: 0,
        merchant_count: 2,
        change_count: 2,
        input_ys: vec![],
        swap_started_at: 0,
    };
    assert!(store
        .begin_swap(&input.order_id, "h", PRICE, 16, 1, 5, &plan, &[])
        .unwrap());
    let change = Change {
        status: ChangeStatus::Available,
        token: Some(Redacted::new(token.clone())),
        ys: vec![],
        expires_at: Some(1),
    };
    assert!(store.finish_settled(&input.order_id, 1, &change).unwrap());
    let record = store.get(&input.order_id).unwrap().expect("record");
    assert_eq!(
        record
            .change
            .as_ref()
            .unwrap()
            .token
            .as_ref()
            .unwrap()
            .expose(),
        token
    );
    let shown = format!("{record:?} {:?}", store.open_obligations().unwrap());
    assert!(shown.contains("<redacted>"));
    assert!(!shown.contains(&token));
}

/// The sweep picks change that is still unclaimed (`available`) at or after
/// its deadline, and nothing else.
#[test]
fn expired_change_is_listed_from_its_deadline_on() {
    let dir = tempfile::tempdir().expect("tempdir");
    let store = Store::open(&dir.path().join("orders.sqlite")).expect("store");
    let plan = Plan {
        keyset_id: "00".into(),
        counter_start: 0,
        merchant_count: 2,
        change_count: 2,
        input_ys: vec![],
        swap_started_at: 0,
    };
    let settle = |order: &str, status: ChangeStatus, expires_at: Option<i64>| {
        assert!(store
            .begin_swap(order, "h", PRICE, 16, 1, 5, &plan, &["y".into()])
            .unwrap());
        let change = Change {
            status,
            token: (status == ChangeStatus::Available).then(|| Redacted::new("t")),
            ys: vec!["y".into()],
            expires_at,
        };
        assert!(store.finish_settled(order, 100, &change).unwrap());
    };
    let (due, later, spent) = (order_id(), order_id(), order_id());
    settle(&due, ChangeStatus::Available, Some(1_000));
    settle(&later, ChangeStatus::Available, Some(2_000));
    settle(&spent, ChangeStatus::Spent, Some(1_000));
    // A swap still in flight owes change but has no deadline yet.
    assert!(store
        .begin_swap(&order_id(), "h", PRICE, 16, 1, 5, &plan, &["y".into()])
        .unwrap());

    assert!(store.expired_changes(999).unwrap().is_empty());
    assert_eq!(
        store.expired_changes(1_000).unwrap(),
        std::slice::from_ref(&due)
    );
    let mut both = store.expired_changes(5_000).unwrap();
    both.sort();
    let mut want = vec![due, later];
    want.sort();
    assert_eq!(both, want);
}

/// A sweep's planned outputs are on disk before its swap is sent, once per
/// order, and survive a restart.
#[test]
fn sweep_plan_is_persisted_once_and_survives_reopen() {
    let dir = tempfile::tempdir().expect("tempdir");
    let path = dir.path().join("orders.sqlite");
    let order = order_id();
    let plan = SweepPlan {
        keyset_id: "00abc".into(),
        counter_start: 40,
        output_count: 2,
        amount_sat: 4,
        started_at: 1_000,
    };
    {
        let store = Store::open(&path).expect("store");
        let swap = Plan {
            keyset_id: "00".into(),
            counter_start: 0,
            merchant_count: 2,
            change_count: 2,
            input_ys: vec![],
            swap_started_at: 0,
        };
        assert!(store
            .begin_swap(&order, "h", PRICE, 16, 1, 5, &swap, &["y".into()])
            .unwrap());
        // A plan only exists for an order the ledger knows.
        assert!(store.begin_sweep(&order_id(), &plan).is_err());
        assert_eq!(store.sweep_plan(&order).unwrap(), None);
        assert!(store.begin_sweep(&order, &plan).unwrap());
        let other = SweepPlan {
            counter_start: 99,
            ..plan.clone()
        };
        assert!(
            !store.begin_sweep(&order, &other).unwrap(),
            "first plan wins"
        );
    }
    let store = Store::open(&path).expect("reopen");
    assert_eq!(store.sweep_plan(&order).unwrap(), Some(plan));
}

/// A mint that answers every pre-swap request correctly but `delay` late,
/// and records each path it is asked for.
async fn slow_mint(delay: Duration) -> (MintUrl, Id, Arc<Mutex<Vec<String>>>) {
    use axum::extract::{Request, State};
    use axum::response::{IntoResponse, Response};
    use cdk::nuts::{
        CheckStateRequest, CheckStateResponse, KeySet, KeySetInfo, KeysResponse, KeysetResponse,
        MintInfo, ProofState, State as ProofStatus,
    };

    let keys = Keys::new(
        (0..8)
            .map(|i| (Amount::from(1u64 << i), SecretKey::generate().public_key()))
            .collect::<BTreeMap<_, _>>(),
    );
    let id = Id::v1_from_keys(&keys);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let state = (seen.clone(), keys, id);
    type S = (Arc<Mutex<Vec<String>>>, Keys, Id);
    async fn answer(State((seen, keys, id)): State<S>, req: Request) -> Response {
        let path = req.uri().path().to_owned();
        seen.lock().unwrap().push(path.clone());
        let json = |v: serde_json::Value| axum::Json(v).into_response();
        let info = KeySetInfo {
            id,
            unit: CurrencyUnit::Sat,
            active: true,
            input_fee_ppk: 0,
            final_expiry: None,
        };
        match path.as_str() {
            "/v1/info" => json(serde_json::to_value(MintInfo::default()).unwrap()),
            "/v1/keysets" => json(
                serde_json::to_value(KeysetResponse {
                    keysets: vec![info],
                })
                .unwrap(),
            ),
            p if p.starts_with("/v1/keys") => json(
                serde_json::to_value(KeysResponse {
                    keysets: vec![KeySet {
                        id,
                        unit: CurrencyUnit::Sat,
                        active: Some(true),
                        keys,
                        input_fee_ppk: 0,
                        final_expiry: None,
                    }],
                })
                .unwrap(),
            ),
            "/v1/checkstate" => {
                let bytes = http_body_util::BodyExt::collect(req.into_body())
                    .await
                    .unwrap()
                    .to_bytes();
                let ask: CheckStateRequest = serde_json::from_slice(&bytes).unwrap();
                let states = ask
                    .ys
                    .into_iter()
                    .map(|y| ProofState {
                        y,
                        state: ProofStatus::Unspent,
                        witness: None,
                    })
                    .collect();
                json(serde_json::to_value(CheckStateResponse { states }).unwrap())
            }
            _ => StatusCode::NOT_FOUND.into_response(),
        }
    }
    let app = axum::Router::new()
        .fallback(answer)
        .layer(axum::middleware::from_fn(
            move |req, next: axum::middleware::Next| async move {
                tokio::time::sleep(delay).await;
                next.run(req).await
            },
        ))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = MintUrl::from_str(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, id, seen)
}

/// The Worker trusts the wallet's `unknown_order` once its grace period has
/// passed (src/orders.py, UNKNOWN_GRACE_S), so a settle must reach the swap
/// within `settle_budget` of arriving or give up without sending it.
#[tokio::test]
async fn a_mint_slower_than_the_settle_budget_gives_up_before_the_swap() {
    for (delay_ms, swapped) in [(0, true), (400, false)] {
        let dir = tempfile::tempdir().expect("tempdir");
        let (mint, id, seen) = slow_mint(Duration::from_millis(delay_ms)).await;
        let mut cfg = config(dir.path(), &mint);
        cfg.net_timeout = Duration::from_secs(5);
        cfg.settle_budget = Duration::from_secs(1);
        let app = router(&open(cfg, random_seed()).await);
        let proof = Proof::new(
            Amount::from(16),
            id,
            Secret::generate(),
            SecretKey::generate().public_key(),
        );
        let token = Token::new(mint.clone(), vec![proof], None, CurrencyUnit::Sat).to_string();
        let order = order_id();
        let (_, body) = settle(&app, &order, &token, PRICE).await;
        let paths = seen.lock().unwrap().clone();
        assert!(paths.iter().any(|p| p == "/v1/checkstate"), "{paths:?}");
        assert_eq!(
            paths.iter().any(|p| p == "/v1/swap"),
            swapped,
            "{delay_ms} ms: {paths:?}"
        );
        if !swapped {
            assert_eq!(body["status"], "failed");
            assert_eq!(body["code"], "mint_unavailable");
            let (_, stored) = get(&app, &format!("/v1/orders/{order}")).await;
            assert_eq!(stored["status"], "failed");
        }
        println!("{delay_ms} ms per request: swap sent {swapped}");
    }
}
