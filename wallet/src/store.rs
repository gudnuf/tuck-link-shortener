//! The order ledger: one swap record per `order_id`, kept apart from CDK's
//! proof store so a seed restore cannot erase what the merchant owes.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::redact::Redacted;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordState {
    /// Outputs are persisted and the swap may have reached the mint.
    Swapping,
    Settled,
    Failed,
}

impl RecordState {
    fn parse(s: &str) -> rusqlite::Result<Self> {
        match s {
            "swapping" => Ok(Self::Swapping),
            "settled" => Ok(Self::Settled),
            "failed" => Ok(Self::Failed),
            _ => Err(rusqlite::Error::InvalidColumnType(
                0,
                "state".into(),
                rusqlite::types::Type::Text,
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChangeStatus {
    /// Recorded with the swap, before the mint answers: if the swap lands,
    /// these outputs are owed to the payer.
    Owed,
    Available,
    None,
    Spent,
    Expired,
}

impl ChangeStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Owed => "owed",
            Self::Available => "available",
            Self::None => "none",
            Self::Spent => "spent",
            Self::Expired => "expired",
        }
    }

    fn parse(s: &str) -> Option<Self> {
        match s {
            "owed" => Some(Self::Owed),
            "available" => Some(Self::Available),
            "none" => Some(Self::None),
            "spent" => Some(Self::Spent),
            "expired" => Some(Self::Expired),
            _ => None,
        }
    }
}

/// The outputs planned for a swap. Every output is derived from the seed at
/// `counter_start..counter_start + merchant_count + change_count`, merchant
/// outputs first, so a NUT-09 restore of that range rebuilds them exactly.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub keyset_id: String,
    pub counter_start: u32,
    pub merchant_count: u32,
    pub change_count: u32,
    /// NUT-07 `Y` values of the payer's inputs (hex). Public points; they
    /// cannot spend anything.
    pub input_ys: Vec<String>,
    pub swap_started_at: i64,
}

#[derive(Debug, Clone)]
pub struct Change {
    pub status: ChangeStatus,
    pub token: Option<Redacted>,
    pub ys: Vec<String>,
    pub expires_at: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct Failure {
    pub code: String,
    pub message: String,
    pub retry_after_s: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct OrderRecord {
    pub order_id: String,
    pub token_hash: String,
    pub state: RecordState,
    pub price_sat: u64,
    pub received_sat: Option<u64>,
    pub fee_sat: Option<u64>,
    pub change_sat: Option<u64>,
    pub plan: Option<Plan>,
    pub settled_at: Option<i64>,
    pub failure: Option<Failure>,
    pub change: Option<Change>,
}

/// The outputs of a sweep swap, persisted before the swap is sent so a
/// restart can restore them (NUT-09) from the merchant seed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SweepPlan {
    pub keyset_id: String,
    /// First NUT-13 counter of the range; `output_count` counters follow.
    pub counter_start: u32,
    pub output_count: u32,
    /// Merchant value the outputs carry: the change less the swap's input fee.
    pub amount_sat: u64,
    pub started_at: i64,
}

/// An open change obligation: change the payer has not claimed yet.
#[derive(Debug, Clone)]
pub struct Obligation {
    pub order_id: String,
    pub status: ChangeStatus,
    pub change_sat: u64,
    pub ys: Vec<String>,
}

pub struct Store {
    conn: Mutex<Connection>,
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS orders (
  order_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('swapping', 'settled', 'failed')),
  price_sat INTEGER NOT NULL,
  received_sat INTEGER,
  fee_sat INTEGER,
  change_sat INTEGER,
  keyset_id TEXT,
  counter_start INTEGER,
  merchant_count INTEGER,
  change_count INTEGER,
  input_ys TEXT,
  swap_started_at INTEGER,
  settled_at INTEGER,
  failure_code TEXT,
  failure_message TEXT,
  retry_after_s INTEGER,
  change_state TEXT CHECK (change_state IN ('owed', 'available', 'none', 'spent', 'expired')),
  change_token TEXT,
  change_ys TEXT,
  change_expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS sweeps (
  order_id TEXT PRIMARY KEY REFERENCES orders (order_id),
  keyset_id TEXT NOT NULL,
  counter_start INTEGER NOT NULL,
  output_count INTEGER NOT NULL,
  amount_sat INTEGER NOT NULL,
  started_at INTEGER NOT NULL
);
";

fn join(ys: &[String]) -> String {
    ys.join(",")
}

fn split(s: Option<String>) -> Vec<String> {
    s.filter(|s| !s.is_empty())
        .map(|s| s.split(',').map(str::to_owned).collect())
        .unwrap_or_default()
}

fn to_i64(v: u64) -> i64 {
    i64::try_from(v).expect("amounts are bounded by the contract")
}

fn opt_u64(row: &Row, col: &str) -> rusqlite::Result<Option<u64>> {
    Ok(row.get::<_, Option<i64>>(col)?.map(|v| v as u64))
}

fn record(row: &Row) -> rusqlite::Result<OrderRecord> {
    let state = RecordState::parse(&row.get::<_, String>("state")?)?;
    let plan = match row.get::<_, Option<String>>("keyset_id")? {
        Some(keyset_id) => Some(Plan {
            keyset_id,
            counter_start: row.get("counter_start")?,
            merchant_count: row.get("merchant_count")?,
            change_count: row.get("change_count")?,
            input_ys: split(row.get("input_ys")?),
            swap_started_at: row.get("swap_started_at")?,
        }),
        None => None,
    };
    let failure = match row.get::<_, Option<String>>("failure_code")? {
        Some(code) => Some(Failure {
            code,
            message: row.get("failure_message")?,
            retry_after_s: opt_u64(row, "retry_after_s")?,
        }),
        None => None,
    };
    let change = match row.get::<_, Option<String>>("change_state")? {
        Some(s) => Some(Change {
            status: ChangeStatus::parse(&s).expect("CHECK constraint"),
            token: row
                .get::<_, Option<String>>("change_token")?
                .map(Redacted::new),
            ys: split(row.get("change_ys")?),
            expires_at: row.get("change_expires_at")?,
        }),
        None => None,
    };
    Ok(OrderRecord {
        order_id: row.get("order_id")?,
        token_hash: row.get("token_hash")?,
        state,
        price_sat: row.get::<_, i64>("price_sat")? as u64,
        received_sat: opt_u64(row, "received_sat")?,
        fee_sat: opt_u64(row, "fee_sat")?,
        change_sat: opt_u64(row, "change_sat")?,
        plan,
        settled_at: row.get("settled_at")?,
        failure,
        change,
    })
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        // FULL: a swap record must be on disk before the mint sees the swap.
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;")?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn get(&self, order_id: &str) -> rusqlite::Result<Option<OrderRecord>> {
        self.conn()
            .query_row(
                "SELECT * FROM orders WHERE order_id = ?1",
                params![order_id],
                record,
            )
            .optional()
    }

    /// Records a failure that happened before any swap. Only replaces a row
    /// that is absent or already failed: a failed order may be paid again.
    pub fn put_failed(
        &self,
        order_id: &str,
        token_hash: &str,
        price_sat: u64,
        failure: &Failure,
    ) -> rusqlite::Result<bool> {
        let n = self.conn().execute(
            "INSERT INTO orders (order_id, token_hash, state, price_sat, failure_code,
                                 failure_message, retry_after_s)
             VALUES (?1, ?2, 'failed', ?3, ?4, ?5, ?6)
             ON CONFLICT (order_id) DO UPDATE SET
               token_hash = excluded.token_hash, price_sat = excluded.price_sat,
               failure_code = excluded.failure_code,
               failure_message = excluded.failure_message,
               retry_after_s = excluded.retry_after_s,
               received_sat = NULL, fee_sat = NULL, change_sat = NULL, keyset_id = NULL,
               counter_start = NULL, merchant_count = NULL, change_count = NULL,
               input_ys = NULL, swap_started_at = NULL, change_state = NULL,
               change_ys = NULL
             WHERE orders.state = 'failed'",
            params![
                order_id,
                token_hash,
                to_i64(price_sat),
                failure.code,
                failure.message,
                failure.retry_after_s.map(to_i64)
            ],
        )?;
        Ok(n == 1)
    }

    /// Persists the planned outputs and the change obligation (the change
    /// outputs' Ys, known from the seed) before the swap request is sent.
    /// Both live in one row written by one statement, so SQLite commits them
    /// together or not at all.
    #[allow(clippy::too_many_arguments)]
    pub fn begin_swap(
        &self,
        order_id: &str,
        token_hash: &str,
        price_sat: u64,
        received_sat: u64,
        fee_sat: u64,
        change_sat: u64,
        plan: &Plan,
        change_ys: &[String],
    ) -> rusqlite::Result<bool> {
        let owed = (!change_ys.is_empty()).then_some(ChangeStatus::Owed.as_str());
        let n = self.conn().execute(
            "INSERT INTO orders (order_id, token_hash, state, price_sat, received_sat, fee_sat,
                                 change_sat, keyset_id, counter_start, merchant_count,
                                 change_count, input_ys, swap_started_at, change_state,
                                 change_ys)
             VALUES (?1, ?2, 'swapping', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT (order_id) DO UPDATE SET
               token_hash = excluded.token_hash, state = 'swapping',
               price_sat = excluded.price_sat, received_sat = excluded.received_sat,
               fee_sat = excluded.fee_sat, change_sat = excluded.change_sat,
               keyset_id = excluded.keyset_id, counter_start = excluded.counter_start,
               merchant_count = excluded.merchant_count, change_count = excluded.change_count,
               input_ys = excluded.input_ys, swap_started_at = excluded.swap_started_at,
               change_state = excluded.change_state, change_ys = excluded.change_ys,
               failure_code = NULL, failure_message = NULL, retry_after_s = NULL
             WHERE orders.state = 'failed'",
            params![
                order_id,
                token_hash,
                to_i64(price_sat),
                to_i64(received_sat),
                to_i64(fee_sat),
                to_i64(change_sat),
                plan.keyset_id,
                plan.counter_start,
                plan.merchant_count,
                plan.change_count,
                join(&plan.input_ys),
                plan.swap_started_at,
                owed,
                join(change_ys)
            ],
        )?;
        Ok(n == 1)
    }

    pub fn finish_settled(
        &self,
        order_id: &str,
        settled_at: i64,
        change: &Change,
    ) -> rusqlite::Result<bool> {
        let n = self.conn().execute(
            "UPDATE orders SET state = 'settled', settled_at = ?2, change_state = ?3,
                               change_token = ?4, change_ys = ?5, change_expires_at = ?6
             WHERE order_id = ?1 AND state = 'swapping'",
            params![
                order_id,
                settled_at,
                change.status.as_str(),
                change.token.as_ref().map(|t| t.expose().to_owned()),
                join(&change.ys),
                change.expires_at
            ],
        )?;
        Ok(n == 1)
    }

    pub fn finish_failed(&self, order_id: &str, failure: &Failure) -> rusqlite::Result<bool> {
        let n = self.conn().execute(
            "UPDATE orders SET state = 'failed', failure_code = ?2, failure_message = ?3,
                               retry_after_s = ?4, change_state = NULL, change_ys = NULL
             WHERE order_id = ?1 AND state = 'swapping'",
            params![
                order_id,
                failure.code,
                failure.message,
                failure.retry_after_s.map(to_i64)
            ],
        )?;
        Ok(n == 1)
    }

    /// Closes an available obligation and purges its token.
    pub fn close_change(&self, order_id: &str, status: ChangeStatus) -> rusqlite::Result<bool> {
        let n = self.conn().execute(
            "UPDATE orders SET change_state = ?2, change_token = NULL
             WHERE order_id = ?1 AND change_state = 'available'",
            params![order_id, status.as_str()],
        )?;
        Ok(n == 1)
    }

    /// Records a sweep's planned outputs. False if the order already has a
    /// plan: a restart must resume that one, never draw a second range.
    pub fn begin_sweep(&self, order_id: &str, plan: &SweepPlan) -> rusqlite::Result<bool> {
        let n = self.conn().execute(
            "INSERT OR IGNORE INTO sweeps
               (order_id, keyset_id, counter_start, output_count, amount_sat, started_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                order_id,
                plan.keyset_id,
                plan.counter_start,
                plan.output_count,
                to_i64(plan.amount_sat),
                plan.started_at
            ],
        )?;
        Ok(n == 1)
    }

    pub fn sweep_plan(&self, order_id: &str) -> rusqlite::Result<Option<SweepPlan>> {
        self.conn()
            .query_row(
                "SELECT keyset_id, counter_start, output_count, amount_sat, started_at
                 FROM sweeps WHERE order_id = ?1",
                [order_id],
                |row| {
                    Ok(SweepPlan {
                        keyset_id: row.get(0)?,
                        counter_start: row.get(1)?,
                        output_count: row.get(2)?,
                        amount_sat: row.get::<_, i64>(3)? as u64,
                        started_at: row.get(4)?,
                    })
                },
            )
            .optional()
    }

    /// Orders whose change is still unclaimed at `now`, past its deadline.
    pub fn expired_changes(&self, now: i64) -> rusqlite::Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT order_id FROM orders
             WHERE change_state = 'available' AND change_expires_at <= ?1",
        )?;
        let rows = stmt.query_map([now], |row| row.get(0))?;
        rows.collect()
    }

    pub fn open_obligations(&self) -> rusqlite::Result<Vec<Obligation>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT order_id, change_state, change_sat, change_ys FROM orders
             WHERE change_state IN ('owed', 'available')",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Obligation {
                order_id: row.get(0)?,
                status: ChangeStatus::parse(&row.get::<_, String>(1)?).expect("CHECK constraint"),
                change_sat: row.get::<_, i64>(2)? as u64,
                ys: split(row.get(3)?),
            })
        })?;
        rows.collect()
    }
}
