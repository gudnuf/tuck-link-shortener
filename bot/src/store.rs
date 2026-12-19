use std::sync::Mutex;

use nostr_sdk::prelude::{EventId, Timestamp};
use rusqlite::{params, Connection, OptionalExtension};

use crate::BoxError;

/// Durable dedupe and backfill cursor. One SQLite file outlives restarts, so
/// an event id seen on any relay, before or after a restart, is handled once.
pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    pub fn open(path: &str) -> Result<Self, BoxError> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS cursor (one INTEGER PRIMARY KEY CHECK (one = 1),
                                                since INTEGER NOT NULL);",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, BoxError> {
        self.conn.lock().map_err(|_| "store lock poisoned".into())
    }

    /// Returns true only for the first caller with this id. Claiming before
    /// acting means a crash mid-reply loses that reply rather than sending two.
    pub fn claim(&self, id: &EventId) -> Result<bool, BoxError> {
        let n = self.conn()?.execute(
            "INSERT OR IGNORE INTO seen (id, at) VALUES (?1, ?2)",
            params![id.to_hex(), Timestamp::now().as_secs() as i64],
        )?;
        Ok(n == 1)
    }

    pub fn cursor(&self) -> Result<Option<Timestamp>, BoxError> {
        let since: Option<i64> = self
            .conn()?
            .query_row("SELECT since FROM cursor WHERE one = 1", [], |r| r.get(0))
            .optional()?;
        Ok(since.map(|s| Timestamp::from_secs(s as u64)))
    }

    /// Moves the cursor forward only. A timestamp from the future is clamped
    /// to now, so a forged `created_at` cannot make the bot skip a backfill.
    pub fn advance(&self, to: Timestamp) -> Result<(), BoxError> {
        let to = to.min(Timestamp::now()).as_secs() as i64;
        self.conn()?.execute(
            "INSERT INTO cursor (one, since) VALUES (1, ?1)
             ON CONFLICT (one) DO UPDATE SET since = max(since, excluded.since)",
            params![to],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claim_survives_reopen_and_cursor_only_advances() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bot.sqlite");
        let path = path.to_str().unwrap();
        let id = EventId::from_byte_array([0; 32]);
        {
            let s = Store::open(path).unwrap();
            assert!(s.claim(&id).unwrap());
            assert!(!s.claim(&id).unwrap());
            assert_eq!(s.cursor().unwrap(), None);
            s.advance(Timestamp::from_secs(1000)).unwrap();
            s.advance(Timestamp::from_secs(500)).unwrap();
        }
        let s = Store::open(path).unwrap();
        assert!(!s.claim(&id).unwrap());
        assert_eq!(s.cursor().unwrap(), Some(Timestamp::from_secs(1000)));
    }

    #[test]
    fn future_timestamps_are_clamped_to_now() {
        let dir = tempfile::tempdir().unwrap();
        let s = Store::open(dir.path().join("b.sqlite").to_str().unwrap()).unwrap();
        s.advance(Timestamp::from_secs(u32::MAX as u64 * 2))
            .unwrap();
        assert!(s.cursor().unwrap().unwrap() <= Timestamp::now());
    }
}
