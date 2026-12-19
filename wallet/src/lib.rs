//! Tuck's merchant wallet: token checks and settlement for paid aliases.

pub mod http;
pub mod redact;
pub mod service;
pub mod store;

use std::collections::HashSet;
use std::fmt;
use std::str::FromStr;

use cdk::amount::SplitTarget;
use cdk::mint_url::MintUrl;
use cdk::nuts::{
    CheckStateRequest, CurrencyUnit, KeySetInfo, Proofs, ProofsMethods, PublicKey, State, Token,
};
use cdk::wallet::{ReceiveOptions, SendKind, SendOptions, Wallet};
use cdk::Amount;
use uuid::Uuid;

/// The only mint Tuck accepts. Test sats, no real funds.
pub const TESTNUT_URL: &str = "https://testnut.cashu.space";

#[derive(Debug, PartialEq, Eq)]
pub enum GuardError {
    Unparseable,
    ForeignMint,
    WrongUnit,
}

/// Rejects a token unless it is one `sat` token from `allowed`.
///
/// Pure: it never touches the network, so a token naming another mint is
/// refused before anything could contact that mint.
pub fn check_token(encoded: &str, allowed: &MintUrl) -> Result<Token, GuardError> {
    let token = Token::from_str(encoded.trim()).map_err(|_| GuardError::Unparseable)?;
    // A multi-mint V3 token has no single mint URL and fails here too.
    let mint = token.mint_url().map_err(|_| GuardError::ForeignMint)?;
    if &mint != allowed {
        return Err(GuardError::ForeignMint);
    }
    // CDK treats a missing unit as `sat`; Tuck requires it to be explicit.
    if token.unit() != Some(CurrencyUnit::Sat) {
        return Err(GuardError::WrongUnit);
    }
    Ok(token)
}

#[derive(Debug)]
pub enum SettleError {
    Guard(GuardError),
    /// The token is worth less than the price after the receive fee. It was
    /// not swapped, so it is still the payer's.
    Underpaid {
        net: u64,
    },
    Cdk(cdk::Error),
}

impl fmt::Display for SettleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Guard(e) => write!(f, "token rejected before any network call: {e:?}"),
            Self::Underpaid { net } => write!(f, "underpaid: {net} sat after fees"),
            Self::Cdk(e) => write!(f, "wallet error: {e}"),
        }
    }
}

impl std::error::Error for SettleError {}

impl From<cdk::Error> for SettleError {
    fn from(e: cdk::Error) -> Self {
        Self::Cdk(e)
    }
}

/// A bearer token. Debug output never shows it.
pub struct ChangeToken(pub String);

impl fmt::Debug for ChangeToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ChangeToken(<redacted>)")
    }
}

#[derive(Debug)]
pub struct Settlement {
    pub gross: u64,
    pub receive_fee: u64,
    pub change_amount: u64,
    pub send_fee: u64,
    /// True when the change was sent from exact proofs with no second swap.
    pub change_offline: bool,
    pub change: Option<ChangeToken>,
}

/// The mint's keysets in the form `Token::proofs` needs to resolve V4 short
/// keyset ids. Served from the local cache when it is fresh.
pub async fn keyset_infos(wallet: &Wallet) -> Result<Vec<KeySetInfo>, cdk::Error> {
    Ok(wallet
        .keysets(Default::default())
        .await?
        .into_iter()
        .map(|k| KeySetInfo {
            id: k.id,
            unit: k.unit,
            active: k.active.unwrap_or(false),
            input_fee_ppk: k.input_fee_ppk,
            final_expiry: k.final_expiry,
        })
        .collect())
}

/// Proofs inside `token`, with short keyset ids resolved from the mint.
pub async fn token_proofs(wallet: &Wallet, token: &Token) -> Result<Proofs, cdk::Error> {
    Ok(token.proofs(&keyset_infos(wallet).await?)?)
}

/// Input fee the mint charges to swap `token`, from the mint's keyset fees.
pub async fn receive_fee(wallet: &Wallet, token: &Token) -> Result<u64, cdk::Error> {
    let proofs = token_proofs(wallet, token).await?;
    Ok(wallet.get_proofs_fee(&proofs).await?.total.to_u64())
}

/// Keeps change owed to a payer out of the merchant's funds after a restore.
///
/// Change outputs come from the merchant's seed, so a NUT-09 restore brings
/// unclaimed change back as unspent merchant proofs. This asks the mint
/// (NUT-07) which of `change` the payer has not redeemed yet and reserves
/// those under `order_id`: reserved proofs are neither counted by
/// `total_balance` nor selected by a send. Returns the amount held.
pub async fn hold_owed_change(
    wallet: &Wallet,
    order_id: Uuid,
    change: &Proofs,
) -> Result<u64, cdk::Error> {
    hold_owed_ys(wallet, order_id, &change.ys()?).await
}

/// [`hold_owed_change`] by NUT-07 `Y` only, for an order ledger that keeps
/// the Ys (known from the seed before the swap) rather than the proofs.
///
/// Idempotent: proofs already reserved stay reserved and are not counted
/// again. Change the mint reports spent is dropped from the store, since the
/// payer has redeemed it.
pub async fn hold_owed_ys(
    wallet: &Wallet,
    order_id: Uuid,
    ys: &[PublicKey],
) -> Result<u64, cdk::Error> {
    if ys.is_empty() {
        return Ok(0);
    }
    let states = wallet
        .mint_connector()
        .post_check_state(CheckStateRequest { ys: ys.to_vec() })
        .await?
        .states;
    let spent: HashSet<_> = states
        .iter()
        .filter(|s| s.state == State::Spent)
        .map(|s| s.y)
        .collect();
    let stored = wallet.localstore.get_proofs_by_ys(ys.to_vec()).await?;
    let mut hold = Vec::new();
    let mut held = 0;
    for p in stored.iter().filter(|p| p.state == State::Unspent) {
        if !spent.contains(&p.y) {
            hold.push(p.y);
            held += p.proof.amount.to_u64();
        }
    }
    let gone: Vec<_> = stored
        .iter()
        .filter(|p| spent.contains(&p.y))
        .map(|p| p.y)
        .collect();
    wallet.localstore.update_proofs(vec![], gone).await?;
    // All-or-nothing in CDK: every Y passed must be stored and unspent.
    wallet.localstore.reserve_proofs(hold, &order_id).await?;
    Ok(held)
}

/// Takes `price` sats from `encoded` and returns the rest as a change token.
///
/// Shape (FEASIBILITY.md): one CDK `receive` whose swap outputs are split so
/// the change exists as exact proofs, then an offline `send` of those proofs.
/// The mint sees one swap; the send leg costs no fee and no network call.
pub async fn settle(
    wallet: &Wallet,
    allowed: &MintUrl,
    encoded: &str,
    price: u64,
) -> Result<Settlement, SettleError> {
    let token = check_token(encoded, allowed).map_err(SettleError::Guard)?;
    let gross = token
        .value()
        .map_err(|_| SettleError::Guard(GuardError::Unparseable))?
        .to_u64();

    let expected_fee = receive_fee(wallet, &token).await?;
    let expected_net = gross.saturating_sub(expected_fee);
    if expected_net < price {
        return Err(SettleError::Underpaid { net: expected_net });
    }

    let change = Amount::from(expected_net - price);
    let keyset = wallet.active_keyset().await?.id;
    let denominations = wallet.get_keyset_fees_and_amounts_by_id(keyset).await?;
    let opts = ReceiveOptions {
        amount_split_target: SplitTarget::Values(
            change.split(&denominations).map_err(cdk::Error::from)?,
        ),
        ..Default::default()
    };
    let net = wallet.receive(encoded.trim(), opts).await?.to_u64();
    let surplus = net.saturating_sub(price);

    let exact = SendOptions {
        send_kind: SendKind::OfflineExact,
        ..Default::default()
    };
    if surplus > 0 {
        if let Ok(prepared) = wallet.prepare_send(Amount::from(surplus), exact).await {
            let fee = prepared.fee().to_u64();
            let token = prepared.confirm(None).await?;
            return Ok(Settlement {
                gross,
                receive_fee: gross - net,
                change_amount: surplus,
                send_fee: fee,
                change_offline: true,
                change: Some(ChangeToken(token.to_string())),
            });
        }
    }

    // Fallback if the fee moved between the check and the receive, so exact
    // change proofs don't exist: an online send that swaps. Its fee depends on
    // the proofs it selects, so shrink the change until change + fee fits.
    let mut target = surplus;
    while target > 0 {
        let prepared = wallet
            .prepare_send(Amount::from(target), SendOptions::default())
            .await?;
        let fee = prepared.fee().to_u64();
        if target + fee <= surplus {
            let token = prepared.confirm(None).await?;
            return Ok(Settlement {
                gross,
                receive_fee: gross - net,
                change_amount: target,
                send_fee: fee,
                change_offline: false,
                change: Some(ChangeToken(token.to_string())),
            });
        }
        prepared.cancel().await?;
        target = surplus.saturating_sub(fee).min(target - 1);
    }
    Ok(Settlement {
        gross,
        receive_fee: gross - net,
        change_amount: 0,
        send_fee: 0,
        change_offline: true,
        change: None,
    })
}
