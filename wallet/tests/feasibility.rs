//! P0 feasibility (PLAN.md §9) against the live Testnut mint.
//!
//! Seeds are generated per run, or the merchant's comes from
//! TUCK_WALLET_TEST_MNEMONIC. Output shows amounts and fees only: never a
//! mnemonic, token, proof or secret.

use std::collections::BTreeSet;
use std::io::ErrorKind;
use std::net::TcpListener;
use std::path::Path;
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
use uuid::Uuid;
use wallet::{
    check_token, hold_owed_change, settle, token_proofs, GuardError, SettleError, TESTNUT_URL,
};

const PRICE: u64 = 10;
const FUND: u64 = 64;
const PAYMENTS: [u64; 2] = [16, 13];

fn random_seed() -> [u8; 64] {
    Mnemonic::generate(12).expect("mnemonic").to_seed("")
}

fn merchant_seed() -> [u8; 64] {
    match std::env::var("TUCK_WALLET_TEST_MNEMONIC") {
        Ok(words) => Mnemonic::parse(words.trim())
            .expect("TUCK_WALLET_TEST_MNEMONIC is not a valid BIP39 mnemonic")
            .to_seed(""),
        Err(_) => random_seed(),
    }
}

async fn open(mint: &str, db: &Path, seed: [u8; 64]) -> Wallet {
    let store = WalletSqliteDatabase::new(db.to_path_buf())
        .await
        .expect("open sqlite");
    Wallet::new(mint, CurrencyUnit::Sat, Arc::new(store), seed, None).expect("wallet")
}

async fn balance(w: &Wallet) -> u64 {
    w.total_balance().await.expect("balance").to_u64()
}

async fn unspent_ys(w: &Wallet) -> BTreeSet<String> {
    w.get_unspent_proofs()
        .await
        .expect("proofs")
        .iter()
        .map(|p| p.y().expect("y").to_string())
        .collect()
}

/// Testnut pays its own bolt11 invoices, so a quote turns paid on its own.
async fn fund(payer: &Wallet, sats: u64) {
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

#[tokio::test(flavor = "multi_thread")]
#[ignore = "calls the live Testnut mint; run with `cargo test -- --ignored`"]
async fn testnut_receive_change_restart_restore() {
    let dir = tempfile::tempdir().expect("tempdir");
    let testnut = MintUrl::from_str(TESTNUT_URL).expect("url");

    // 1. Fund the payer from a Testnut quote.
    let payer = open(TESTNUT_URL, &dir.path().join("payer.sqlite"), random_seed()).await;
    fund(&payer, FUND).await;
    let payer_funded = balance(&payer).await;
    assert_eq!(payer_funded, FUND);

    // 2. The merchant settles each payment: one receive swap whose outputs
    // include the change as exact proofs, then an offline send of them.
    let seed = merchant_seed();
    let merchant_db = dir.path().join("merchant.sqlite");
    let merchant = open(TESTNUT_URL, &merchant_db, seed).await;
    let mut changes = Vec::new();
    let mut kept = 0;
    for payment in PAYMENTS {
        let prepared = payer
            .prepare_send(Amount::from(payment), SendOptions::default())
            .await
            .expect("payer prepare_send");
        let payer_send_fee = prepared.fee().to_u64();
        let token = prepared
            .confirm(None)
            .await
            .expect("payer send")
            .to_string();
        println!(
            "payer: sent {payment}, send fee {payer_send_fee}, left {}",
            balance(&payer).await
        );

        let s = settle(&merchant, &testnut, &token, PRICE)
            .await
            .expect("settle");
        let delta = balance(&merchant).await - kept;
        kept += delta;
        println!(
            "merchant: gross {}, receive fee {}, change {}, send fee {}, offline {}, kept {delta}",
            s.gross, s.receive_fee, s.change_amount, s.send_fee, s.change_offline
        );
        assert_eq!(s.gross, payment);
        assert_eq!(
            s.gross - s.receive_fee - s.change_amount - s.send_fee,
            delta
        );
        assert_eq!(delta, PRICE, "merchant keeps exactly the price");
        assert!(s.change_offline, "change sent without a second swap");
        assert_eq!(s.send_fee, 0);
        let change = s.change.expect("overpaid, so change exists");
        let proofs = token_proofs(&merchant, &Token::from_str(&change.0).expect("token"))
            .await
            .expect("change proofs");
        // P1 stores these per order; the order id is the reservation key.
        changes.push((Uuid::new_v4(), s.change_amount, change, proofs));
    }
    let merchant_ys = unspent_ys(&merchant).await;
    let change_total: u64 = changes.iter().map(|c| c.1).sum();

    // 3a. Restore from the seed alone before the payer claims the change.
    // CDK derives the change outputs from the merchant's seed, so the restore
    // does collide: it finds the owed change as unspent merchant funds.
    let early = open(TESTNUT_URL, &dir.path().join("restore-early.sqlite"), seed).await;
    let r = early.restore().await.expect("early restore");
    println!(
        "restore before claim: unspent {}, spent {}, pending {}",
        r.unspent.to_u64(),
        r.spent.to_u64(),
        r.pending.to_u64()
    );
    assert_eq!(
        r.unspent.to_u64(),
        kept + change_total,
        "restore brings unclaimed change back"
    );
    assert_eq!(balance(&early).await, kept + change_total);

    // Reconcile: reserve the owed change under its order id.
    let mut held = 0;
    for (order_id, _, _, proofs) in &changes {
        held += hold_owed_change(&early, *order_id, proofs)
            .await
            .expect("hold change");
    }
    let spendable = balance(&early).await;
    println!("after reconcile: held {held}, spendable {spendable}");
    assert_eq!(held, change_total);
    assert_eq!(spendable, kept, "owed change is not merchant balance");
    assert!(
        early
            .prepare_send(Amount::from(kept + 1), SendOptions::default())
            .await
            .is_err(),
        "owed change cannot be spent"
    );
    drop(early);

    // The payer redeems the change at Testnut.
    for (_, amount, token, _) in &changes {
        let before = balance(&payer).await;
        let got = payer
            .receive(&token.0, ReceiveOptions::default())
            .await
            .expect("payer redeems change")
            .to_u64();
        println!(
            "payer: redeemed change {got} of {amount} (fee {}), balance {}",
            *amount - got,
            balance(&payer).await
        );
        assert_eq!(balance(&payer).await, before + got);
    }

    // NUT-07: the mint reports every change proof spent once redeemed.
    let all_change: Vec<Proof> = changes.iter().flat_map(|c| c.3.clone()).collect();
    let states = merchant
        .check_proofs_spent(all_change.clone())
        .await
        .expect("NUT-07");
    let spent = states.iter().filter(|s| s.state == State::Spent).count();
    println!(
        "NUT-07: {spent} of {} change proofs spent",
        all_change.len()
    );
    assert_eq!(spent, all_change.len());

    // 3b. Restart: drop the merchant and reopen from the same seed and DB.
    drop(merchant);
    let merchant = open(TESTNUT_URL, &merchant_db, seed).await;
    assert_eq!(balance(&merchant).await, kept);
    assert_eq!(unspent_ys(&merchant).await, merchant_ys);
    println!("restart: balance {}, same proofs", balance(&merchant).await);

    // 3c. NUT-09 restore from the seed alone into a fresh DB.
    let fresh = open(TESTNUT_URL, &dir.path().join("restore.sqlite"), seed).await;
    let r = fresh.restore().await.expect("restore");
    println!(
        "restore after claim: unspent {}, spent {}, pending {}",
        r.unspent.to_u64(),
        r.spent.to_u64(),
        r.pending.to_u64()
    );
    assert_eq!(r.unspent.to_u64(), kept);
    assert_eq!(balance(&fresh).await, kept);
    assert_eq!(unspent_ys(&fresh).await, merchant_ys);
    for (order_id, _, _, proofs) in &changes {
        let held = hold_owed_change(&fresh, *order_id, proofs)
            .await
            .expect("hold change");
        assert_eq!(held, 0, "redeemed change is not held");
    }
    assert_eq!(balance(&fresh).await, kept);

    // The restored wallet must resume past the used counters: reusing one
    // would make the mint refuse the new outputs as already signed. A full
    // swap of every proof forces new outputs.
    let proofs = fresh.get_unspent_proofs().await.expect("proofs");
    fresh
        .swap(None, SplitTarget::default(), proofs, None, false, false)
        .await
        .expect("restored wallet can swap");
    let after = balance(&fresh).await;
    println!(
        "restored wallet: swapped all, fee {}, left {after}",
        kept - after
    );
}

fn fake_token(mint: &MintUrl, unit: CurrencyUnit) -> String {
    // Structurally valid, worthless proofs: the guard must refuse on mint or
    // unit before anything could ask a mint about them.
    let id = Id::from_str("017bc604aaa08e9b58804bdd552286f15d75ebdaa3d1bccc2a52fc7406b4040fda")
        .expect("id");
    let c = SecretKey::generate().public_key();
    let proof = Proof::new(Amount::from(16), id, Secret::generate(), c);
    Token::new(mint.clone(), vec![proof], None, unit).to_string()
}

fn listener() -> (TcpListener, MintUrl) {
    let l = TcpListener::bind("127.0.0.1:0").expect("bind");
    l.set_nonblocking(true).expect("nonblocking");
    let url = MintUrl::from_str(&format!("http://{}", l.local_addr().expect("addr"))).expect("url");
    (l, url)
}

fn assert_untouched(l: &TcpListener, who: &str) {
    match l.accept() {
        Err(e) if e.kind() == ErrorKind::WouldBlock => {}
        Ok(_) => panic!("{who} received a connection"),
        Err(e) => panic!("{who}: {e}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn foreign_mint_or_unit_rejected_before_any_network_call() {
    // Two local listeners stand in for mints. The wallet trusts `allowed`;
    // `foreign` is another mint. Neither may see a connection.
    let (allowed_l, allowed) = listener();
    let (foreign_l, foreign) = listener();
    let store = cdk_sqlite::wallet::memory::empty().await.expect("db");
    let wallet = Wallet::new(
        &allowed.to_string(),
        CurrencyUnit::Sat,
        Arc::new(store),
        random_seed(),
        None,
    )
    .expect("wallet");

    let cases = [
        (
            fake_token(&foreign, CurrencyUnit::Sat),
            GuardError::ForeignMint,
        ),
        (
            fake_token(&allowed, CurrencyUnit::Usd),
            GuardError::WrongUnit,
        ),
        (
            fake_token(&allowed, CurrencyUnit::Msat),
            GuardError::WrongUnit,
        ),
        ("cashuBnot-a-token".to_string(), GuardError::Unparseable),
    ];
    for (token, want) in cases {
        match settle(&wallet, &allowed, &token, PRICE).await {
            Err(SettleError::Guard(got)) => assert_eq!(got, want),
            other => panic!("expected {want:?}, got {other:?}"),
        }
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_untouched(&allowed_l, "allowed mint");
    assert_untouched(&foreign_l, "foreign mint");

    // Control: a real wallet call does reach the listener, so the checks
    // above would have seen a connection.
    let _ = tokio::time::timeout(Duration::from_millis(500), wallet.fetch_mint_info()).await;
    assert!(
        allowed_l.accept().is_ok(),
        "control: a wallet call connects"
    );

    // The real allowlist accepts a Testnut sat token and nothing else.
    let testnut = MintUrl::from_str(TESTNUT_URL).expect("url");
    assert!(check_token(&fake_token(&testnut, CurrencyUnit::Sat), &testnut).is_ok());
    assert_eq!(
        check_token(&fake_token(&foreign, CurrencyUnit::Sat), &testnut).unwrap_err(),
        GuardError::ForeignMint
    );
}
