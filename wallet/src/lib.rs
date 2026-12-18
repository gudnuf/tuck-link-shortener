//! Tuck's merchant wallet: token checks and settlement for paid aliases.

use std::fmt;
use std::str::FromStr;

use cdk::mint_url::MintUrl;
use cdk::nuts::{CurrencyUnit, KeySetInfo, Token};
use cdk::wallet::{ReceiveOptions, SendOptions, Wallet};
use cdk::Amount;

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
    Underpaid { net: u64 },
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
    pub change: Option<ChangeToken>,
}

/// Input fee the mint charges to swap `token`, from the mint's keyset fees.
pub async fn receive_fee(wallet: &Wallet, token: &Token) -> Result<u64, cdk::Error> {
    let infos: Vec<KeySetInfo> = wallet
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
        .collect();
    let proofs = token.proofs(&infos)?;
    Ok(wallet.get_proofs_fee(&proofs).await?.total.to_u64())
}

/// Takes `price` sats from `encoded` and returns the rest as a change token.
///
/// Shape: CDK `receive`, then one `send` of the change, with fees counted on
/// both legs so the merchant keeps exactly `price`. See FEASIBILITY.md.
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

    let net = wallet
        .receive(encoded.trim(), ReceiveOptions::default())
        .await?
        .to_u64();
    let surplus = net.saturating_sub(price);

    // The send fee depends on which proofs the send selects, so shrink the
    // change until change + fee fits in the surplus.
    let mut target = surplus;
    while target > 0 {
        let prepared = wallet
            .prepare_send(Amount::from(target), SendOptions::default())
            .await?;
        let fee = prepared.fee().to_u64();
        if target + fee <= surplus {
            let change = prepared.confirm(None).await?;
            return Ok(Settlement {
                gross,
                receive_fee: gross - net,
                change_amount: target,
                send_fee: fee,
                change: Some(ChangeToken(change.to_string())),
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
        change: None,
    })
}
