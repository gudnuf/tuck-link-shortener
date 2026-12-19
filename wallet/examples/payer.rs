//! A disposable Testnut payer for the live paid E2E (`npm run test:paid-live`).
//!
//! Each command prints one JSON line of amounts, states and token ids. A
//! token id is the first 16 hex digits of the token's SHA-256; the token
//! itself stays in `<state>/tokens/<id>` (mode 0600) and is never printed.
//! The helper posts tokens to the Worker itself, so they never pass through
//! the test runner either.
//!
//! ```text
//! payer <state> fund <sats>                  mint from an auto-paid Testnut quote
//! payer <state> balance
//! payer <state> pay <checkout-url> <sats>    send a token of <sats> to a checkout
//! payer <state> repost <checkout-url> <id>   post a stored token again
//! payer <state> foreign <checkout-url> <mint-url>   post a worthless foreign-mint token
//! payer <state> claim <checkout-url>         store the change token from <url>/change
//! payer <state> check <id>                   NUT-07 state of a stored token's proofs
//! payer <state> redeem <id>                  receive a stored token into the payer
//! ```

use std::fs;
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use bip39::Mnemonic;
use cdk::amount::SplitTarget;
use cdk::mint_url::MintUrl;
use cdk::nuts::{CurrencyUnit, Id, MintQuoteState, PaymentMethod, Proof, SecretKey, State, Token};
use cdk::secret::Secret;
use cdk::wallet::{ReceiveOptions, SendOptions, Wallet};
use cdk::Amount;
use cdk_sqlite::WalletSqliteDatabase;
use serde_json::{json, Value};
use wallet::service::sha256_hex;
use wallet::{token_proofs, TESTNUT_URL};

type Res<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn private_file(path: &Path, contents: &str) -> Res<()> {
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    f.write_all(contents.as_bytes()).map_err(err)
}

/// The payer's seed: random, generated on first use, kept in the state dir.
fn seed(state: &Path) -> Res<[u8; 64]> {
    let path = state.join("payer.mnemonic");
    if !path.exists() {
        let words = Mnemonic::generate(12).map_err(err)?.to_string();
        private_file(&path, &words)?;
    }
    let words = fs::read_to_string(&path).map_err(err)?;
    Ok(Mnemonic::parse(words.trim()).map_err(err)?.to_seed(""))
}

async fn open(state: &Path) -> Res<Wallet> {
    fs::create_dir_all(state.join("tokens")).map_err(err)?;
    fs::set_permissions(state, fs::Permissions::from_mode(0o700)).map_err(err)?;
    let store = WalletSqliteDatabase::new(state.join("payer.sqlite"))
        .await
        .map_err(err)?;
    Wallet::new(
        TESTNUT_URL,
        CurrencyUnit::Sat,
        Arc::new(store),
        seed(state)?,
        None,
    )
    .map_err(err)
}

fn store_token(state: &Path, token: &str) -> Res<String> {
    let id = sha256_hex(token)[..16].to_string();
    let path = state.join("tokens").join(&id);
    if !path.exists() {
        private_file(&path, token)?;
    }
    Ok(id)
}

fn load_token(state: &Path, id: &str) -> Res<String> {
    if id.len() != 16 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("token id must be 16 hex digits".into());
    }
    fs::read_to_string(state.join("tokens").join(id)).map_err(|_| format!("no token {id}"))
}

async fn balance(w: &Wallet) -> Res<u64> {
    Ok(w.total_balance().await.map_err(err)?.to_u64())
}

async fn fund(w: &Wallet, sats: u64) -> Res<Value> {
    let quote = w
        .mint_quote(PaymentMethod::BOLT11, Some(Amount::from(sats)), None, None)
        .await
        .map_err(err)?;
    for _ in 0..30 {
        let q = w.check_mint_quote_status(&quote.id).await.map_err(err)?;
        if q.state == MintQuoteState::Paid {
            w.mint(&quote.id, SplitTarget::default(), None)
                .await
                .map_err(err)?;
            return Ok(json!({ "funded_sat": sats, "balance_sat": balance(w).await? }));
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    Err("Testnut quote not paid after 30 s".into())
}

/// Posts `token` to a checkout the way the web form does. Returns the HTTP
/// status and the order state shown on the page.
async fn post(checkout: &str, token: &str) -> Res<Value> {
    let url = reqwest::Url::parse(checkout).map_err(err)?;
    let res = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(err)?
        .post(url.clone())
        .header("origin", url.origin().ascii_serialization())
        .form(&[("token", token)])
        .send()
        .await
        .map_err(err)?;
    let status = res.status().as_u16();
    let page = res.text().await.map_err(err)?;
    if page.contains(token) {
        return Err("the checkout page echoed the token".into());
    }
    Ok(json!({ "status": status, "state": between(&page, "Order state: <strong>", "<") }))
}

fn between<'a>(text: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let rest = &text[text.find(start)? + start.len()..];
    Some(&rest[..rest.find(end)?])
}

async fn pay(w: &Wallet, state: &Path, checkout: &str, sats: u64) -> Res<Value> {
    let token = w
        .prepare_send(Amount::from(sats), SendOptions::default())
        .await
        .map_err(err)?
        .confirm(None)
        .await
        .map_err(err)?
        .to_string();
    let id = store_token(state, &token)?;
    let mut out = post(checkout, &token).await?;
    out["token_id"] = id.into();
    out["sent_sat"] = sats.into();
    Ok(out)
}

/// Structurally valid, worthless proofs that name `mint`.
fn foreign_token(mint: &str) -> Res<String> {
    let mint = MintUrl::from_str(mint).map_err(err)?;
    let id = Id::from_str("017bc604aaa08e9b58804bdd552286f15d75ebdaa3d1bccc2a52fc7406b4040fda")
        .map_err(err)?;
    let c = SecretKey::generate().public_key();
    let proof = Proof::new(Amount::from(16), id, Secret::generate(), c);
    Ok(Token::new(mint, vec![proof], None, CurrencyUnit::Sat).to_string())
}

async fn claim(state: &Path, checkout: &str) -> Res<Value> {
    let res = reqwest::get(format!("{checkout}/change"))
        .await
        .map_err(err)?;
    let status = res.status().as_u16();
    let page = res.text().await.map_err(err)?;
    let Some(token) = between(&page, "<textarea readonly>", "</textarea>") else {
        return Ok(json!({ "status": status, "token_id": null }));
    };
    let token = Token::from_str(token.trim()).map_err(err)?;
    let sat = token.value().map_err(err)?.to_u64();
    let id = store_token(state, &token.to_string())?;
    Ok(json!({ "status": status, "token_id": id, "change_sat": sat }))
}

async fn check(w: &Wallet, state: &Path, id: &str) -> Res<Value> {
    let token = Token::from_str(&load_token(state, id)?).map_err(err)?;
    let proofs = token_proofs(w, &token).await.map_err(err)?;
    let states = w.check_proofs_spent(proofs).await.map_err(err)?;
    let count = |s: State| states.iter().filter(|p| p.state == s).count();
    Ok(
        json!({ "unspent": count(State::Unspent), "spent": count(State::Spent),
               "proofs": states.len() }),
    )
}

async fn redeem(w: &Wallet, state: &Path, id: &str) -> Res<Value> {
    let before = balance(w).await?;
    let got = w
        .receive(&load_token(state, id)?, ReceiveOptions::default())
        .await
        .map_err(err)?
        .to_u64();
    Ok(json!({ "received_sat": got, "balance_before_sat": before,
               "balance_sat": balance(w).await? }))
}

async fn run(args: &[String]) -> Res<Value> {
    let [state, cmd, rest @ ..] = args else {
        return Err("usage: payer <state-dir> <command> [args]".into());
    };
    let state = PathBuf::from(state);
    let arg = |i: usize| rest.get(i).map(String::as_str).ok_or("missing argument");
    let sats = |i: usize| -> Res<u64> { arg(i)?.parse().map_err(err) };
    let w = open(&state).await?;
    match cmd.as_str() {
        "fund" => fund(&w, sats(0)?).await,
        "balance" => Ok(json!({ "balance_sat": balance(&w).await? })),
        "pay" => pay(&w, &state, arg(0)?, sats(1)?).await,
        "repost" => post(arg(0)?, &load_token(&state, arg(1)?)?).await,
        "foreign" => post(arg(0)?, &foreign_token(arg(1)?)?).await,
        "claim" => claim(&state, arg(0)?).await,
        "check" => check(&w, &state, arg(0)?).await,
        "redeem" => redeem(&w, &state, arg(0)?).await,
        other => Err(format!("unknown command {other:?}")),
    }
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args).await {
        Ok(v) => {
            println!("{v}");
            ExitCode::SUCCESS
        }
        Err(e) => {
            // Errors carry CDK or HTTP messages, never a token: tokens are
            // only ever read from their files and sent in a request body.
            println!("{}", json!({ "error": e }));
            ExitCode::FAILURE
        }
    }
}
