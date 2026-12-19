//! Order settlement with a durable swap record, NUT-09 reconciliation and
//! change obligations (PLAN.md §9).
//!
//! The swap is built here rather than through `Wallet::receive` so that every
//! output is derived from a counter range written to the order ledger before
//! the mint is contacted. The mint still sees the P0 shape: one swap whose
//! outputs already hold the change as exact proofs, and no second leg.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use cdk::amount::SplitTarget;
use cdk::dhke::{construct_proofs, hash_to_curve};
use cdk::mint_url::MintUrl;
use cdk::nuts::{
    BlindSignature, CheckStateRequest, CurrencyUnit, Id, PreMintSecrets, Proof, Proofs,
    ProofsMethods, PublicKey, RestoreRequest, State, SwapRequest, Token,
};
use cdk::secp256k1::hashes::{sha256, Hash};
use cdk::wallet::types::ProofInfo;
use cdk::wallet::Wallet;
use cdk::Amount;
use cdk_sqlite::WalletSqliteDatabase;
use wallet_contract::{
    ChangeClaim, ChangeState, Message, OrderFailed, OrderFailedStatus, OrderId, OrderPending,
    OrderPendingStatus, OrderResult, OrderSettled, OrderSettledStatus, PriceSat, Sat,
    SettleFailureCode, UnixSeconds,
};

use crate::redact::Redacted;
use crate::store::{
    Change, ChangeStatus, Failure, OrderRecord, Plan, RecordState, Store, SweepPlan,
};
use crate::{check_token, hold_owed_ys, keyset_infos, GuardError, TESTNUT_URL};
use uuid::Uuid;

/// The mint said nothing definite yet; the Worker should ask again.
const RETRY_AFTER_S: u64 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CrashPoint {
    /// The swap record is on disk; the swap request was never sent.
    AfterPersist,
    /// The mint signed the outputs; nothing about it was stored.
    AfterMintAccept,
    /// The sweep plan is on disk; the sweep swap was never sent.
    AfterSweepPersist,
    /// The mint signed the sweep's outputs; nothing about it was stored.
    AfterSweepSwap,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub mint_url: MintUrl,
    pub state_dir: PathBuf,
    /// Bound on each mint request.
    pub net_timeout: Duration,
    /// How long after a swap was sent an unanswered swap may still land. Until
    /// then, "no signatures and inputs unspent" is reported as pending.
    pub reconcile_grace: Duration,
    /// Longest a settle may spend before its swap record is written. Past it
    /// the settle fails without contacting the mint with a swap.
    pub settle_budget: Duration,
    pub change_ttl: Duration,
    /// Unix seconds for every deadline the service sets or checks.
    pub clock: Clock,
    /// Test hook: stop at this point as if the process died.
    #[cfg(feature = "test-hooks")]
    pub crash_at: Option<CrashPoint>,
    /// Test hook: at `crash_at`, end the process instead of returning
    /// `Crashed`, so a test can restart the real binary mid-swap.
    #[cfg(feature = "test-hooks")]
    pub crash_exits: bool,
}

impl Config {
    pub fn testnut(state_dir: PathBuf) -> Self {
        Self {
            mint_url: MintUrl::from_str(TESTNUT_URL).expect("valid URL"),
            state_dir,
            net_timeout: Duration::from_secs(10),
            reconcile_grace: Duration::from_secs(120),
            settle_budget: Duration::from_secs(10),
            change_ttl: Duration::from_secs(7 * 24 * 3600),
            clock: Clock::system(),
            #[cfg(feature = "test-hooks")]
            crash_at: None,
            #[cfg(feature = "test-hooks")]
            crash_exits: false,
        }
    }
}

/// The settle request after contract validation.
#[derive(Debug, Clone)]
pub struct SettleInput {
    pub order_id: String,
    pub token: Redacted,
    pub price_sat: u64,
}

#[derive(Debug)]
pub enum ServiceError {
    UnknownOrder,
    /// Another token was already used for this order, or the order is not
    /// settled when change is asked for.
    Conflict(&'static str),
    Internal(String),
    /// Only from a test crash hook: the process "died" here.
    Crashed(CrashPoint),
}

impl From<rusqlite::Error> for ServiceError {
    fn from(e: rusqlite::Error) -> Self {
        Self::Internal(format!("ledger: {e}"))
    }
}

/// The result of [`Service::restore_from_seed`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Restore {
    /// Unspent value the NUT-09 scan found, owed change included.
    pub found_sat: u64,
    /// Owed change reserved again by this call.
    pub held_sat: u64,
    pub balance: Balance,
}

/// The CDK reservation key for an order's held change.
pub fn order_uuid(order_id: &str) -> Uuid {
    let digest = sha256::Hash::hash(order_id.as_bytes()).to_byte_array();
    Uuid::from_bytes(digest[..16].try_into().expect("16 bytes"))
}

/// What the merchant holds, net of change it owes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Balance {
    pub merchant_sat: u64,
    /// Unclaimed change, including change of a swap whose outcome is not
    /// known yet: if the mint signed it, it is owed.
    pub owed_sat: u64,
}

pub struct Service {
    cfg: Config,
    wallet: Wallet,
    seed: [u8; 64],
    store: Store,
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Test hook: SHA-256 of the change token computed at a crash point.
    #[cfg(feature = "test-hooks")]
    pub crash_change_hash: Mutex<Option<String>>,
}

/// Injectable so a test can cross the 7-day change window without waiting.
#[derive(Clone)]
pub struct Clock(Arc<dyn Fn() -> i64 + Send + Sync>);

impl Clock {
    pub fn system() -> Self {
        Self(Arc::new(now))
    }

    pub fn new(f: impl Fn() -> i64 + Send + Sync + 'static) -> Self {
        Self(Arc::new(f))
    }

    pub fn now(&self) -> i64 {
        (self.0)()
    }
}

impl std::fmt::Debug for Clock {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Clock")
    }
}

/// What one [`Service::sweep_expired`] pass did.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Swept {
    /// Expired changes swapped into merchant funds.
    pub swept: usize,
    /// Merchant value gained, after the sweep swaps' input fees.
    pub swept_sat: u64,
    /// Expired changes the payer had already redeemed; closed as spent.
    pub redeemed: usize,
}

pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock after 1970")
        .as_secs() as i64
}

pub fn sha256_hex(s: &str) -> String {
    sha256::Hash::hash(s.as_bytes()).to_string()
}

fn ys_hex(ys: &[PublicKey]) -> Vec<String> {
    ys.iter().map(|y| y.to_hex()).collect()
}

fn parse_ys(ys: &[String]) -> Result<Vec<PublicKey>, ServiceError> {
    ys.iter()
        .map(|y| PublicKey::from_hex(y).map_err(|e| ServiceError::Internal(format!("y: {e}"))))
        .collect()
}

fn failure(code: SettleFailureCode, message: &str) -> Failure {
    let retry = (code == SettleFailureCode::MintUnavailable).then_some(RETRY_AFTER_S);
    Failure {
        code: code.to_string(),
        message: message.to_owned(),
        retry_after_s: retry,
    }
}

fn internal(e: impl std::fmt::Display) -> ServiceError {
    ServiceError::Internal(e.to_string())
}

/// Builds the contract result for a stored record.
pub fn to_result(r: &OrderRecord) -> Result<OrderResult, ServiceError> {
    let order_id = OrderId::try_from(r.order_id.as_str()).map_err(internal)?;
    Ok(match r.state {
        RecordState::Swapping => OrderPending {
            order_id,
            status: OrderPendingStatus::Pending,
        }
        .into(),
        RecordState::Settled => {
            let (received, fee, change) = (
                r.received_sat.unwrap_or(0),
                r.fee_sat.unwrap_or(0),
                r.change_sat.unwrap_or(0),
            );
            assert_eq!(
                received,
                r.price_sat + fee + change,
                "received_sat = price_sat + fee_sat + change_sat"
            );
            OrderSettled {
                order_id,
                status: OrderSettledStatus::Settled,
                price_sat: PriceSat(r.price_sat.try_into().map_err(internal)?),
                received_sat: Sat(received as i64),
                fee_sat: Sat(fee as i64),
                change_sat: Sat(change as i64),
                settled_at: UnixSeconds(r.settled_at.unwrap_or(0)),
            }
            .into()
        }
        RecordState::Failed => {
            let f = r
                .failure
                .as_ref()
                .ok_or_else(|| internal("failed without code"))?;
            OrderFailed {
                order_id,
                status: OrderFailedStatus::Failed,
                code: SettleFailureCode::from_str(&f.code).map_err(internal)?,
                message: Message::try_from(f.message.as_str()).map_err(internal)?,
                retry_after_s: f.retry_after_s.and_then(std::num::NonZeroU64::new),
            }
            .into()
        }
    })
}

/// What a NUT-09 restore of a planned output range found.
enum Restored {
    /// Every planned output is signed, in plan order.
    All(Vec<BlindSignature>),
    /// None is signed: the swap never reached the mint, or was refused.
    Nothing,
    Unreachable,
}

enum Net<T> {
    Ok(T),
    /// The mint answered with an error.
    Err(cdk::Error),
    /// No answer within `net_timeout`.
    Timeout,
}

impl Service {
    /// Opens the CDK proof store and the order ledger under `cfg.state_dir`.
    /// No network call happens here.
    pub async fn open(cfg: Config, seed: [u8; 64]) -> Result<Self, ServiceError> {
        #[cfg(not(feature = "test-hooks"))]
        if cfg.mint_url.to_string() != TESTNUT_URL {
            return Err(ServiceError::Internal(
                "only the Testnut mint is allowed".into(),
            ));
        }
        std::fs::create_dir_all(&cfg.state_dir).map_err(internal)?;
        let cdk_db = WalletSqliteDatabase::new(cfg.state_dir.join("cdk.sqlite"))
            .await
            .map_err(internal)?;
        let wallet = Wallet::new(
            &cfg.mint_url.to_string(),
            CurrencyUnit::Sat,
            Arc::new(cdk_db),
            seed,
            None,
        )
        .map_err(internal)?;
        let store = Store::open(&cfg.state_dir.join("orders.sqlite"))?;
        Ok(Self {
            cfg,
            wallet,
            seed,
            store,
            locks: Mutex::new(HashMap::new()),
            #[cfg(feature = "test-hooks")]
            crash_change_hash: Mutex::new(None),
        })
    }

    pub fn wallet(&self) -> &Wallet {
        &self.wallet
    }

    fn crash(&self, _point: CrashPoint) -> Result<(), ServiceError> {
        #[cfg(feature = "test-hooks")]
        if self.cfg.crash_at == Some(_point) {
            if self.cfg.crash_exits {
                std::process::exit(70);
            }
            return Err(ServiceError::Crashed(_point));
        }
        Ok(())
    }

    async fn net<T>(&self, f: impl Future<Output = Result<T, cdk::Error>>) -> Net<T> {
        match tokio::time::timeout(self.cfg.net_timeout, f).await {
            Ok(Ok(v)) => Net::Ok(v),
            Ok(Err(e)) => Net::Err(e),
            Err(_) => Net::Timeout,
        }
    }

    fn order_lock(&self, order_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.locks.lock().unwrap_or_else(|e| e.into_inner());
        // Drop locks nobody holds, so the map does not grow with every order.
        locks.retain(|_, l| Arc::strong_count(l) > 1);
        locks.entry(order_id.to_owned()).or_default().clone()
    }

    /// POST /v1/settle. Idempotent by `order_id`; bounded by `net_timeout`
    /// per mint request.
    pub async fn settle(&self, input: &SettleInput) -> Result<OrderResult, ServiceError> {
        let arrived = tokio::time::Instant::now();
        let lock = self.order_lock(&input.order_id);
        let _held = lock.lock().await;
        let hash = sha256_hex(input.token.expose().trim());
        if let Some(r) = self.store.get(&input.order_id)? {
            if r.state != RecordState::Failed && r.token_hash != hash {
                return Err(ServiceError::Conflict(
                    "order already paid with another token",
                ));
            }
            match r.state {
                RecordState::Settled => return to_result(&r),
                RecordState::Swapping => return self.reconcile(r).await,
                // The Worker returned the order to `reserved`; pay again.
                RecordState::Failed => {}
            }
        }
        let result = self.attempt(input, &hash, arrived).await;
        if let Ok(OrderResult::Failed(f)) = &result {
            tracing::info!(order_id = %input.order_id, code = %f.code, "settle failed");
        }
        result
    }

    /// A failure before any swap: nothing was sent that could spend the token.
    fn fail_early(
        &self,
        input: &SettleInput,
        hash: &str,
        code: SettleFailureCode,
        message: &str,
    ) -> Result<OrderResult, ServiceError> {
        self.store.put_failed(
            &input.order_id,
            hash,
            input.price_sat,
            &failure(code, message),
        )?;
        to_result(
            &self
                .store
                .get(&input.order_id)?
                .ok_or(ServiceError::UnknownOrder)?,
        )
    }

    async fn attempt(
        &self,
        input: &SettleInput,
        hash: &str,
        arrived: tokio::time::Instant,
    ) -> Result<OrderResult, ServiceError> {
        use SettleFailureCode as C;
        let encoded = input.token.expose().trim();
        let price = input.price_sat;

        // Pure checks first: a foreign mint is never contacted.
        let token = match check_token(encoded, &self.cfg.mint_url) {
            Ok(t) => t,
            Err(GuardError::Unparseable) => {
                return self.fail_early(input, hash, C::InvalidToken, "token is not a Cashu token")
            }
            Err(GuardError::ForeignMint) => {
                return self.fail_early(input, hash, C::WrongMint, "token is from another mint")
            }
            Err(GuardError::WrongUnit) => {
                return self.fail_early(input, hash, C::WrongUnit, "token unit is not sat")
            }
        };

        let unavailable = "mint did not answer; token not spent";
        let infos = match self.net(keyset_infos(&self.wallet)).await {
            Net::Ok(i) => i,
            _ => return self.fail_early(input, hash, C::MintUnavailable, unavailable),
        };
        let proofs = match token.proofs(&infos) {
            Ok(p) if !p.is_empty() => p,
            _ => return self.fail_early(input, hash, C::InvalidToken, "token keyset is unknown"),
        };
        let gross = proofs.total_amount().map_err(internal)?.to_u64();
        let fee = self
            .wallet
            .get_proofs_fee(&proofs)
            .await
            .map_err(internal)?
            .total
            .to_u64();
        if gross < price + fee {
            let msg = format!("token is worth {gross} sat; {price} sat plus {fee} sat fee needed");
            return self.fail_early(input, hash, C::Underpaid, &msg);
        }
        let change = gross - fee - price;

        let ys = proofs.ys().map_err(internal)?;
        let states = match self
            .net(
                self.wallet
                    .mint_connector()
                    .post_check_state(CheckStateRequest { ys: ys.clone() }),
            )
            .await
        {
            Net::Ok(s) => s.states,
            _ => return self.fail_early(input, hash, C::MintUnavailable, unavailable),
        };
        if states.len() != ys.len() || states.iter().any(|s| s.state != State::Unspent) {
            return self.fail_early(input, hash, C::AlreadySpent, "token was already spent");
        }

        let keyset = match self.net(self.wallet.active_keyset()).await {
            Net::Ok(k) => k.id,
            _ => return self.fail_early(input, hash, C::MintUnavailable, unavailable),
        };
        let fees_and_amounts = match self
            .net(self.wallet.get_keyset_fees_and_amounts_by_id(keyset))
            .await
        {
            Net::Ok(f) => f,
            _ => return self.fail_early(input, hash, C::MintUnavailable, unavailable),
        };
        let count = |amount: u64| -> Result<u32, ServiceError> {
            if amount == 0 {
                return Ok(0);
            }
            let parts = Amount::from(amount)
                .split(&fees_and_amounts)
                .map_err(internal)?;
            Ok(parts.len() as u32)
        };
        let (merchant_count, change_count) = (count(price)?, count(change)?);
        let total = merchant_count + change_count;

        // The Worker takes "unknown_order" to mean no swap was sent once its
        // grace period has passed, so no record may be written after that.
        if arrived.elapsed() > self.cfg.settle_budget {
            let msg = "mint answered too slowly; token not spent";
            return self.fail_early(input, hash, C::MintUnavailable, msg);
        }
        // Reserve the counter range, then persist it, then contact the mint.
        let end = self
            .wallet
            .localstore
            .increment_keyset_counter(&keyset, total)
            .await
            .map_err(internal)?;
        let plan = Plan {
            keyset_id: keyset.to_string(),
            counter_start: end - total,
            merchant_count,
            change_count,
            input_ys: ys_hex(&ys),
            swap_started_at: self.cfg.clock.now(),
        };
        let premints = self.premints(keyset, &plan, price, change, &fees_and_amounts)?;
        // The change Ys are known before the mint answers, so the obligation
        // is on disk even if the process dies after the mint signs.
        let change_ys = premints.secrets()[merchant_count as usize..]
            .iter()
            .map(|s| hash_to_curve(s.as_bytes()).map(|y| y.to_hex()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(internal)?;
        if !self.store.begin_swap(
            &input.order_id,
            hash,
            price,
            gross,
            fee,
            change,
            &plan,
            &change_ys,
        )? {
            return Err(internal("swap record already exists"));
        }
        self.crash(CrashPoint::AfterPersist)?;

        let request = SwapRequest::new(proofs, premints.blinded_messages());
        let swap = self
            .net(self.wallet.mint_connector().post_swap(request))
            .await;
        let record = self
            .store
            .get(&input.order_id)?
            .ok_or(ServiceError::UnknownOrder)?;
        match swap {
            Net::Ok(resp) => self.finish(&record, resp.signatures).await,
            // A definitive refusal: the mint did not sign, so the token is
            // untouched. Already-spent is not definitive in CDK; reconcile
            // decides it from NUT-07.
            Net::Err(e) if e.is_definitive_failure() => {
                tracing::info!(order_id = %input.order_id, "mint refused the swap");
                let f = failure(C::InvalidToken, "mint refused the token; not spent");
                self.store.finish_failed(&input.order_id, &f)?;
                to_result(
                    &self
                        .store
                        .get(&input.order_id)?
                        .ok_or(ServiceError::UnknownOrder)?,
                )
            }
            _ => self.reconcile(record).await,
        }
    }

    fn premints(
        &self,
        keyset: Id,
        plan: &Plan,
        price: u64,
        change: u64,
        fees_and_amounts: &cdk::amount::FeeAndAmounts,
    ) -> Result<PreMintSecrets, ServiceError> {
        let mut all = PreMintSecrets::from_seed(
            keyset,
            plan.counter_start,
            &self.seed,
            Amount::from(price),
            &SplitTarget::None,
            fees_and_amounts,
        )
        .map_err(internal)?;
        if change > 0 {
            all.combine(
                PreMintSecrets::from_seed(
                    keyset,
                    plan.counter_start + plan.merchant_count,
                    &self.seed,
                    Amount::from(change),
                    &SplitTarget::None,
                    fees_and_amounts,
                )
                .map_err(internal)?,
            );
        }
        if all.len() as u32 != plan.merchant_count + plan.change_count {
            return Err(internal("premint count differs from the plan"));
        }
        Ok(all)
    }

    /// Turns the mint's signatures for `record`'s planned outputs into
    /// merchant proofs and a change token, and stores the result.
    async fn finish(
        &self,
        record: &OrderRecord,
        signatures: Vec<BlindSignature>,
    ) -> Result<OrderResult, ServiceError> {
        let plan = record.plan.as_ref().ok_or_else(|| internal("no plan"))?;
        let keyset = Id::from_str(&plan.keyset_id).map_err(internal)?;
        let n = plan.merchant_count + plan.change_count;
        if signatures.len() as u32 != n {
            return Err(internal("mint returned the wrong number of signatures"));
        }
        let proofs = self.unblind(keyset, plan.counter_start, signatures).await?;
        let (merchant, change): (Proofs, Proofs) = {
            let mut merchant = proofs;
            let change = merchant.split_off(plan.merchant_count as usize);
            // No DLEQ on change: a restore must rebuild the same token bytes,
            // and the mint may not return the same DLEQ nonce twice.
            (
                merchant,
                change
                    .into_iter()
                    .map(|p| Proof { dleq: None, ..p })
                    .collect(),
            )
        };
        let sum = |p: &Proofs| p.total_amount().map(|a| a.to_u64()).map_err(internal);
        if sum(&merchant)? != record.price_sat || sum(&change)? != record.change_sat.unwrap_or(0) {
            return Err(internal("signed amounts differ from the plan"));
        }
        let change_token = (!change.is_empty()).then(|| {
            Redacted::new(
                Token::new(
                    self.cfg.mint_url.clone(),
                    change.clone(),
                    None,
                    CurrencyUnit::Sat,
                )
                .to_string(),
            )
        });

        #[cfg(feature = "test-hooks")]
        if self.cfg.crash_at == Some(CrashPoint::AfterMintAccept) {
            let hash = change_token.as_ref().map(|t| sha256_hex(t.expose()));
            if self.cfg.crash_exits {
                // A hash only: the live E2E compares it with the recovered change.
                tracing::warn!(
                    change_sha256 = hash.as_deref().unwrap_or("none"),
                    "test crash"
                );
            }
            *self.crash_change_hash.lock().unwrap() = hash;
        }
        self.crash(CrashPoint::AfterMintAccept)?;

        // A crash between these two writes is safe: reconcile re-adds only
        // proofs the store lacks, then writes the ledger.
        self.store_merchant(merchant).await?;

        let settled_at = self.cfg.clock.now();
        let change_ys = ys_hex(&change.ys().map_err(internal)?);
        let planned = record
            .change
            .as_ref()
            .map(|c| c.ys.clone())
            .unwrap_or_default();
        if change_ys != planned {
            return Err(internal(
                "signed change differs from the recorded obligation",
            ));
        }
        let change_record = match change_token {
            Some(token) => Change {
                status: ChangeStatus::Available,
                token: Some(token),
                ys: change_ys,
                expires_at: Some(settled_at + self.cfg.change_ttl.as_secs() as i64),
            },
            None => Change {
                status: ChangeStatus::None,
                token: None,
                ys: vec![],
                expires_at: None,
            },
        };
        self.store
            .finish_settled(&record.order_id, settled_at, &change_record)?;
        let stored = self
            .store
            .get(&record.order_id)?
            .ok_or(ServiceError::UnknownOrder)?;
        tracing::info!(
            order_id = %record.order_id,
            received = stored.received_sat,
            fee = stored.fee_sat,
            change = stored.change_sat,
            "settled"
        );
        to_result(&stored)
    }

    /// NUT-09 restore of `count` outputs from `start`, derived from the seed.
    async fn restore_range(
        &self,
        keyset: Id,
        start: u32,
        count: u32,
    ) -> Result<Restored, ServiceError> {
        let premints = PreMintSecrets::restore_batch(keyset, &self.seed, start, start + count)
            .map_err(internal)?;
        let restore = RestoreRequest {
            outputs: premints.blinded_messages(),
        };
        let resp = match self
            .net(self.wallet.mint_connector().post_restore(restore))
            .await
        {
            Net::Ok(r) => r,
            _ => return Ok(Restored::Unreachable),
        };
        if resp.signatures.is_empty() {
            return Ok(Restored::Nothing);
        }
        let by_secret: HashMap<PublicKey, BlindSignature> = resp
            .outputs
            .iter()
            .zip(resp.signatures)
            .map(|(o, s)| (o.blinded_secret, s))
            .collect();
        premints
            .iter()
            .map(|pm| by_secret.get(&pm.blinded_message.blinded_secret).cloned())
            .collect::<Option<Vec<_>>>()
            .map(Restored::All)
            .ok_or_else(|| internal("mint signed only part of the planned outputs"))
    }

    /// Checks the mint's signatures for the outputs at `start..` and turns
    /// them into proofs.
    async fn unblind(
        &self,
        keyset: Id,
        start: u32,
        signatures: Vec<BlindSignature>,
    ) -> Result<Proofs, ServiceError> {
        let premints = PreMintSecrets::restore_batch(
            keyset,
            &self.seed,
            start,
            start + signatures.len() as u32,
        )
        .map_err(internal)?;
        let keys = self.wallet.keyset(keyset).await.map_err(internal)?.keys;
        for (sig, pm) in signatures.iter().zip(premints.iter()) {
            if sig.keyset_id != keyset {
                return Err(internal("signature keyset differs from the plan"));
            }
            let key = keys
                .amount_key(sig.amount)
                .ok_or_else(|| internal("no key for amount"))?;
            match sig.verify_dleq(key, pm.blinded_message.blinded_secret) {
                Ok(()) | Err(cdk::nuts::nut12::Error::MissingDleqProof) => {}
                Err(_) => return Err(internal("DLEQ proof does not verify")),
            }
        }
        construct_proofs(signatures, premints.rs(), premints.secrets(), &keys).map_err(internal)
    }

    /// Adds merchant proofs the store does not hold yet, so a recovery that
    /// repeats this step after a crash adds nothing twice.
    async fn store_merchant(&self, proofs: Proofs) -> Result<(), ServiceError> {
        let known: HashSet<PublicKey> = self
            .wallet
            .localstore
            .get_proofs_by_ys(proofs.ys().map_err(internal)?)
            .await
            .map_err(internal)?
            .into_iter()
            .map(|p| p.y)
            .collect();
        let added = proofs
            .into_iter()
            .filter(|p| p.y().map(|y| !known.contains(&y)).unwrap_or(false))
            .map(|p| {
                ProofInfo::new(
                    p,
                    self.cfg.mint_url.clone(),
                    State::Unspent,
                    CurrencyUnit::Sat,
                )
            })
            .collect::<Result<Vec<_>, _>>()
            .map_err(internal)?;
        self.wallet
            .localstore
            .update_proofs(added, vec![])
            .await
            .map_err(internal)
    }

    /// Decides a `swapping` record from the mint: NUT-09 restore of its
    /// planned outputs, then NUT-07 on its inputs if nothing was signed.
    async fn reconcile(&self, record: OrderRecord) -> Result<OrderResult, ServiceError> {
        if record.state != RecordState::Swapping {
            return to_result(&record);
        }
        let plan = record.plan.as_ref().ok_or_else(|| internal("no plan"))?;
        let keyset = Id::from_str(&plan.keyset_id).map_err(internal)?;
        let n = plan.merchant_count + plan.change_count;
        match self.restore_range(keyset, plan.counter_start, n).await? {
            Restored::All(sigs) => {
                tracing::info!(order_id = %record.order_id, "recovered by NUT-09 restore");
                return self.finish(&record, sigs).await;
            }
            Restored::Unreachable => return to_result(&record),
            Restored::Nothing => {}
        }

        let ys = parse_ys(&plan.input_ys)?;
        let states = match self
            .net(
                self.wallet
                    .mint_connector()
                    .post_check_state(CheckStateRequest { ys }),
            )
            .await
        {
            Net::Ok(s) => s.states,
            _ => return to_result(&record),
        };
        let f = if states.iter().any(|s| s.state == State::Spent) {
            // Spent, yet none of our outputs signed: someone else spent it.
            failure(SettleFailureCode::AlreadySpent, "token was already spent")
        } else if states.iter().any(|s| s.state != State::Unspent)
            || self.cfg.clock.now() - plan.swap_started_at
                < self.cfg.reconcile_grace.as_secs() as i64
        {
            return to_result(&record);
        } else {
            failure(
                SettleFailureCode::MintUnavailable,
                "swap did not reach the mint; token not spent",
            )
        };
        self.store.finish_failed(&record.order_id, &f)?;
        to_result(
            &self
                .store
                .get(&record.order_id)?
                .ok_or(ServiceError::UnknownOrder)?,
        )
    }

    /// GET /v1/orders/{id}: the stored result, reconciling a stuck swap.
    pub async fn order(&self, order_id: &str) -> Result<OrderResult, ServiceError> {
        let record = self
            .store
            .get(order_id)?
            .ok_or(ServiceError::UnknownOrder)?;
        if record.state != RecordState::Swapping {
            return to_result(&record);
        }
        let lock = self.order_lock(order_id);
        // A settle still running holds the lock; report pending meanwhile.
        let Ok(_held) = tokio::time::timeout(self.cfg.net_timeout, lock.lock()).await else {
            return to_result(&record);
        };
        let record = self
            .store
            .get(order_id)?
            .ok_or(ServiceError::UnknownOrder)?;
        self.reconcile(record).await
    }

    /// GET /v1/orders/{id}/change: the same token until NUT-07 reports it
    /// spent (then purged) or the claim window ends (then swept).
    pub async fn change(&self, order_id: &str) -> Result<ChangeClaim, ServiceError> {
        let lock = self.order_lock(order_id);
        let _held = lock.lock().await;
        let record = self
            .store
            .get(order_id)?
            .ok_or(ServiceError::UnknownOrder)?;
        if record.state != RecordState::Settled {
            return Err(ServiceError::Conflict("order is not settled"));
        }
        let change = record
            .change
            .clone()
            .ok_or_else(|| internal("settled without change"))?;
        if change.status == ChangeStatus::Available {
            let expires_at = change.expires_at.unwrap_or(0);
            if self.cfg.clock.now() >= expires_at {
                // If the mint is unreachable the change stays available and
                // the next claim or sweep pass tries again.
                self.sweep(&record, &change).await?;
            } else {
                let ys = parse_ys(&change.ys)?;
                let n = ys.len();
                let req = CheckStateRequest { ys };
                if let Net::Ok(r) = self
                    .net(self.wallet.mint_connector().post_check_state(req))
                    .await
                {
                    if r.states.len() == n && r.states.iter().all(|s| s.state == State::Spent) {
                        self.store.close_change(order_id, ChangeStatus::Spent)?;
                        // Drop a restore hold on the redeemed proofs, if any.
                        self.wallet
                            .localstore
                            .update_proofs(vec![], r.states.iter().map(|s| s.y).collect())
                            .await
                            .map_err(internal)?;
                        tracing::info!(order_id, "change spent; token purged");
                    }
                }
            }
        }
        let record = self
            .store
            .get(order_id)?
            .ok_or(ServiceError::UnknownOrder)?;
        let change = record
            .change
            .ok_or_else(|| internal("settled without change"))?;
        Ok(ChangeClaim {
            order_id: OrderId::try_from(order_id).map_err(internal)?,
            state: match change.status {
                ChangeStatus::Available => ChangeState::Available,
                ChangeStatus::None => ChangeState::None,
                ChangeStatus::Spent => ChangeState::Spent,
                ChangeStatus::Expired => ChangeState::Expired,
                ChangeStatus::Owed => return Err(internal("settled order with owed change")),
            },
            change_sat: Sat(record.change_sat.unwrap_or(0) as i64),
            token: change
                .token
                .map(|t| wallet_contract::CashuToken::try_from(t.expose()))
                .transpose()
                .map_err(internal)?,
            expires_at: change.expires_at.map(UnixSeconds),
        })
    }

    /// Sweeps every change whose claim window has ended. The binary runs it
    /// at start and then hourly; a claim past the deadline also sweeps.
    pub async fn sweep_expired(&self) -> Result<Swept, ServiceError> {
        let mut out = Swept::default();
        for order_id in self.store.expired_changes(self.cfg.clock.now())? {
            let lock = self.order_lock(&order_id);
            let _held = lock.lock().await;
            let Some(record) = self.store.get(&order_id)? else {
                continue;
            };
            // A claim may have closed it while this pass waited for the lock.
            let Some(change) = record.change.clone() else {
                continue;
            };
            if change.status != ChangeStatus::Available {
                continue;
            }
            match self.sweep(&record, &change).await? {
                Some((ChangeStatus::Expired, sat)) => {
                    out.swept += 1;
                    out.swept_sat += sat;
                }
                Some(_) => out.redeemed += 1,
                None => {}
            }
        }
        Ok(out)
    }

    /// The claim window ended: the change token is swapped into fresh
    /// merchant proofs, so a payer who kept a copy can no longer spend it.
    /// Crash-safe like settlement: the output range is on disk before the
    /// swap is sent, and a later pass restores it (NUT-09) before deciding
    /// anything else. Returns the status the change was closed with and the
    /// value gained, or `None` if the mint's answer is not known yet and the
    /// change stays available.
    async fn sweep(
        &self,
        record: &OrderRecord,
        change: &Change,
    ) -> Result<Option<(ChangeStatus, u64)>, ServiceError> {
        let order_id = record.order_id.as_str();
        let token = change
            .token
            .as_ref()
            .ok_or_else(|| internal("no change token"))?;
        let token = Token::from_str(token.expose()).map_err(internal)?;
        let infos = match self.net(keyset_infos(&self.wallet)).await {
            Net::Ok(i) => i,
            _ => return Ok(None),
        };
        let inputs = token.proofs(&infos).map_err(internal)?;

        let plan = match self.store.sweep_plan(order_id)? {
            Some(plan) => {
                match self.decide_sweep(order_id, change, &plan).await? {
                    Some(done) => return Ok(Some(done)),
                    // Nothing signed and the change is unspent: send again.
                    None if self.change_unspent(change).await? => plan,
                    None => return Ok(None),
                }
            }
            None => {
                let Some(plan) = self.plan_sweep(&inputs).await? else {
                    return Ok(None);
                };
                if !self.store.begin_sweep(order_id, &plan)? {
                    return Err(internal("sweep plan already exists"));
                }
                self.crash(CrashPoint::AfterSweepPersist)?;
                plan
            }
        };

        let keyset = Id::from_str(&plan.keyset_id).map_err(internal)?;
        let fees_and_amounts = match self
            .net(self.wallet.get_keyset_fees_and_amounts_by_id(keyset))
            .await
        {
            Net::Ok(f) => f,
            _ => return Ok(None),
        };
        let outputs = PreMintSecrets::from_seed(
            keyset,
            plan.counter_start,
            &self.seed,
            Amount::from(plan.amount_sat),
            &SplitTarget::None,
            &fees_and_amounts,
        )
        .map_err(internal)?;
        if outputs.len() as u32 != plan.output_count {
            return Err(internal("sweep outputs differ from the plan"));
        }
        let request = SwapRequest::new(inputs, outputs.blinded_messages());
        match self
            .net(self.wallet.mint_connector().post_swap(request))
            .await
        {
            Net::Ok(resp) => {
                self.crash(CrashPoint::AfterSweepSwap)?;
                self.finish_sweep(order_id, change, &plan, resp.signatures)
                    .await
                    .map(Some)
            }
            // Refused, or no answer: the restore decides whether it landed.
            // CDK error texts are not logged: they could quote proof data.
            _ => {
                let done = self.decide_sweep(order_id, change, &plan).await?;
                if done.is_none() {
                    tracing::warn!(order_id, "sweep not confirmed by the mint; will retry");
                }
                Ok(done)
            }
        }
    }

    /// Reserves the counter range for a sweep of `inputs`, or `None` if the
    /// mint is unreachable.
    async fn plan_sweep(&self, inputs: &Proofs) -> Result<Option<SweepPlan>, ServiceError> {
        let gross = inputs.total_amount().map_err(internal)?.to_u64();
        let fee = self
            .wallet
            .get_proofs_fee(inputs)
            .await
            .map_err(internal)?
            .total
            .to_u64();
        let amount = gross
            .checked_sub(fee)
            .filter(|a| *a > 0)
            .ok_or_else(|| internal("change is worth less than the sweep fee"))?;
        let keyset = match self.net(self.wallet.active_keyset()).await {
            Net::Ok(k) => k.id,
            _ => return Ok(None),
        };
        let fees_and_amounts = match self
            .net(self.wallet.get_keyset_fees_and_amounts_by_id(keyset))
            .await
        {
            Net::Ok(f) => f,
            _ => return Ok(None),
        };
        let count = Amount::from(amount)
            .split(&fees_and_amounts)
            .map_err(internal)?
            .len() as u32;
        let end = self
            .wallet
            .localstore
            .increment_keyset_counter(&keyset, count)
            .await
            .map_err(internal)?;
        Ok(Some(SweepPlan {
            keyset_id: keyset.to_string(),
            counter_start: end - count,
            output_count: count,
            amount_sat: amount,
            started_at: self.cfg.clock.now(),
        }))
    }

    /// Settles a planned sweep from the mint's state: its outputs signed
    /// (finish it), or the change spent with none of them signed (the payer
    /// redeemed it). `None` while neither is known.
    async fn decide_sweep(
        &self,
        order_id: &str,
        change: &Change,
        plan: &SweepPlan,
    ) -> Result<Option<(ChangeStatus, u64)>, ServiceError> {
        let keyset = Id::from_str(&plan.keyset_id).map_err(internal)?;
        match self
            .restore_range(keyset, plan.counter_start, plan.output_count)
            .await?
        {
            Restored::All(sigs) => {
                tracing::info!(order_id, "sweep recovered by NUT-09 restore");
                return self
                    .finish_sweep(order_id, change, plan, sigs)
                    .await
                    .map(Some);
            }
            Restored::Unreachable => return Ok(None),
            Restored::Nothing => {}
        }
        let ys = parse_ys(&change.ys)?;
        let n = ys.len();
        let states = match self
            .net(
                self.wallet
                    .mint_connector()
                    .post_check_state(CheckStateRequest { ys: ys.clone() }),
            )
            .await
        {
            Net::Ok(r) => r.states,
            _ => return Ok(None),
        };
        if states.len() == n && states.iter().all(|s| s.state == State::Spent) {
            self.wallet
                .localstore
                .update_proofs(vec![], ys)
                .await
                .map_err(internal)?;
            self.store.close_change(order_id, ChangeStatus::Spent)?;
            tracing::info!(order_id, "change redeemed before the sweep");
            return Ok(Some((ChangeStatus::Spent, 0)));
        }
        Ok(None)
    }

    async fn change_unspent(&self, change: &Change) -> Result<bool, ServiceError> {
        let ys = parse_ys(&change.ys)?;
        let n = ys.len();
        Ok(
            match self
                .net(
                    self.wallet
                        .mint_connector()
                        .post_check_state(CheckStateRequest { ys }),
                )
                .await
            {
                Net::Ok(r) => {
                    r.states.len() == n && r.states.iter().all(|s| s.state == State::Unspent)
                }
                _ => false,
            },
        )
    }

    /// Stores the swept proofs as merchant funds and closes the change.
    async fn finish_sweep(
        &self,
        order_id: &str,
        change: &Change,
        plan: &SweepPlan,
        signatures: Vec<BlindSignature>,
    ) -> Result<(ChangeStatus, u64), ServiceError> {
        if signatures.len() as u32 != plan.output_count {
            return Err(internal("mint returned the wrong number of signatures"));
        }
        let keyset = Id::from_str(&plan.keyset_id).map_err(internal)?;
        let proofs = self.unblind(keyset, plan.counter_start, signatures).await?;
        if proofs.total_amount().map_err(internal)?.to_u64() != plan.amount_sat {
            return Err(internal("swept amount differs from the plan"));
        }
        self.store_merchant(proofs).await?;
        // A seed restore may hold the change proofs; they are spent now.
        self.wallet
            .localstore
            .update_proofs(vec![], parse_ys(&change.ys)?)
            .await
            .map_err(internal)?;
        self.store.close_change(order_id, ChangeStatus::Expired)?;
        tracing::info!(
            order_id,
            swept_sat = plan.amount_sat,
            "change expired; swept"
        );
        Ok((ChangeStatus::Expired, plan.amount_sat))
    }

    /// Merchant funds exclude change still owed, even if its proofs sit in
    /// the proof store (as they do right after a seed restore).
    pub async fn balance(&self) -> Result<Balance, ServiceError> {
        let obligations = self.store.open_obligations()?;
        let owed: HashSet<String> = obligations.iter().flat_map(|o| o.ys.clone()).collect();
        let mut merchant_sat = 0;
        for p in self.wallet.get_unspent_proofs().await.map_err(internal)? {
            if !owed.contains(&p.y().map_err(internal)?.to_hex()) {
                merchant_sat += p.amount.to_u64();
            }
        }
        Ok(Balance {
            merchant_sat,
            owed_sat: obligations.iter().map(|o| o.change_sat).sum(),
        })
    }

    /// NUT-09 restore of the whole wallet from the seed, then the holds.
    /// Restore finds unclaimed change too, since it comes from the seed
    /// (FEASIBILITY.md). Every open obligation in the ledger, settled or still
    /// mid-swap, is reserved again under its order with `hold_owed_ys`, so it
    /// is neither counted nor spent.
    pub async fn restore_from_seed(&self) -> Result<Restore, ServiceError> {
        let restored = self.wallet.restore().await.map_err(internal)?;
        Ok(Restore {
            found_sat: restored.unspent.to_u64(),
            held_sat: self.hold_obligations().await?,
            balance: self.balance().await?,
        })
    }

    /// Reapplies the hold for every open obligation. Idempotent.
    pub async fn hold_obligations(&self) -> Result<u64, ServiceError> {
        let mut held = 0;
        for o in self.store.open_obligations()? {
            held += hold_owed_ys(&self.wallet, order_uuid(&o.order_id), &parse_ys(&o.ys)?)
                .await
                .map_err(internal)?;
        }
        Ok(held)
    }
}
