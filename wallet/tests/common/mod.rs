//! Shared helpers for the service tests. Output shows amounts and codes
//! only: never a mnemonic, token, proof or secret.
#![allow(dead_code)]

use std::net::TcpListener;
use std::path::Path;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use bip39::Mnemonic;
use cdk::amount::SplitTarget;
use cdk::mint_url::MintUrl;
use cdk::nuts::{CurrencyUnit, Id, MintQuoteState, PaymentMethod, Proof, SecretKey, Token};
use cdk::secret::Secret;
use cdk::wallet::{SendOptions, Wallet};
use cdk::Amount;
use cdk_sqlite::WalletSqliteDatabase;
use http_body_util::BodyExt;
use serde_json::Value;
use tower::ServiceExt;
use wallet::redact::Redacted;
use wallet::service::{Config, Service};

pub const SECRET: &str = "test-secret-0123456789abcdef0123456789";
pub const PRICE: u64 = 10;

pub fn random_seed() -> [u8; 64] {
    Mnemonic::generate(12).expect("mnemonic").to_seed("")
}

/// `ord_` plus 26 characters from [0-9a-f], within the contract pattern.
pub fn order_id() -> String {
    format!("ord_{}", &Secret::generate().to_string()[..26])
}

pub fn testnut() -> MintUrl {
    MintUrl::from_str(wallet::TESTNUT_URL).expect("url")
}

pub fn config(dir: &Path, mint: &MintUrl) -> Config {
    let mut cfg = Config::testnut(dir.to_path_buf());
    cfg.mint_url = mint.clone();
    cfg.net_timeout = Duration::from_secs(15);
    cfg
}

pub async fn open(cfg: Config, seed: [u8; 64]) -> Arc<Service> {
    Arc::new(Service::open(cfg, seed).await.expect("open service"))
}

pub fn router(service: &Arc<Service>) -> Router {
    wallet::http::router(service.clone(), Redacted::new(SECRET))
}

pub async fn call(
    app: &Router,
    method: &str,
    path: &str,
    auth: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(path);
    if let Some(a) = auth {
        req = req.header("authorization", a);
    }
    let req = match body {
        Some(b) => req
            .header("content-type", "application/json")
            .body(Body::from(b.to_string())),
        None => req.body(Body::empty()),
    }
    .expect("request");
    let resp = app.clone().oneshot(req).await.expect("response");
    let status = resp.status();
    let bytes = resp.into_body().collect().await.expect("body").to_bytes();
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, value)
}

pub fn bearer() -> String {
    format!("Bearer {SECRET}")
}

pub async fn settle(app: &Router, order: &str, token: &str, price: u64) -> (StatusCode, Value) {
    let body = serde_json::json!({ "order_id": order, "token": token, "price_sat": price });
    call(app, "POST", "/v1/settle", Some(&bearer()), Some(body)).await
}

pub async fn get(app: &Router, path: &str) -> (StatusCode, Value) {
    call(app, "GET", path, Some(&bearer()), None).await
}

/// Structurally valid, worthless proofs from `mint`.
pub fn fake_token(mint: &MintUrl, unit: CurrencyUnit) -> String {
    let id = Id::from_str("017bc604aaa08e9b58804bdd552286f15d75ebdaa3d1bccc2a52fc7406b4040fda")
        .expect("id");
    let c = SecretKey::generate().public_key();
    let proof = Proof::new(Amount::from(16), id, Secret::generate(), c);
    Token::new(mint.clone(), vec![proof], None, unit).to_string()
}

/// A local port that accepts nothing, for "no connection happened" checks.
pub fn listener() -> (TcpListener, MintUrl) {
    let l = TcpListener::bind("127.0.0.1:0").expect("bind");
    l.set_nonblocking(true).expect("nonblocking");
    let url = MintUrl::from_str(&format!("http://{}", l.local_addr().expect("addr"))).expect("url");
    (l, url)
}

pub fn untouched(l: &TcpListener) -> bool {
    matches!(l.accept(), Err(e) if e.kind() == std::io::ErrorKind::WouldBlock)
}

pub async fn payer(dir: &Path) -> Wallet {
    let store = WalletSqliteDatabase::new(dir.join("payer.sqlite"))
        .await
        .expect("open sqlite");
    Wallet::new(
        wallet::TESTNUT_URL,
        CurrencyUnit::Sat,
        Arc::new(store),
        random_seed(),
        None,
    )
    .expect("wallet")
}

/// Testnut pays its own bolt11 invoices, so a quote turns paid on its own.
pub async fn fund(payer: &Wallet, sats: u64) {
    let quote = payer
        .mint_quote(PaymentMethod::BOLT11, Some(Amount::from(sats)), None, None)
        .await
        .expect("mint quote");
    for _ in 0..30 {
        let q = payer
            .check_mint_quote_status(&quote.id)
            .await
            .expect("quote status");
        if q.state == MintQuoteState::Paid {
            payer
                .mint(&quote.id, SplitTarget::default(), None)
                .await
                .expect("mint");
            return;
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    panic!("Testnut quote not paid after 30 s");
}

pub async fn pay(payer: &Wallet, sats: u64) -> String {
    payer
        .prepare_send(Amount::from(sats), SendOptions::default())
        .await
        .expect("prepare send")
        .confirm(None)
        .await
        .expect("send")
        .to_string()
}

pub async fn balance(w: &Wallet) -> u64 {
    w.total_balance().await.expect("balance").to_u64()
}
