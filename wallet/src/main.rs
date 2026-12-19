//! Local wallet service. Loopback only: the wallet has no public endpoint
//! (PLAN.md §9).
//!
//! `wallet new-test-mnemonic <path>` writes fresh BIP39 words to a new file
//! with mode 0600 and prints nothing else; `scripts/paid-dev` uses it once
//! per state directory.
//!
//! Environment:
//! - `TUCK_WALLET_SECRET`: shared bearer secret, at least 32 characters.
//! - `TUCK_WALLET_TEST_MNEMONIC`: BIP39 seed words (test-only identity).
//! - `TUCK_WALLET_STATE`: state directory (default `wallet/state`).
//! - `TUCK_WALLET_ADDR`: listen address (default `127.0.0.1:8790`).
//! - `TUCK_WALLET_TEST_CRASH_AT`: `after-persist`, `after-mint-accept`,
//!   `after-sweep-persist` or `after-sweep-swap`; only
//!   in a `test-hooks` build. The process exits at that point of a settle
//!   or sweep.

use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use bip39::Mnemonic;
use tracing::Level;
use tracing_subscriber::filter::Targets;
use tracing_subscriber::prelude::*;
use wallet::redact::Redacted;
use wallet::service::{Config, Service};

fn env(name: &str) -> Result<Redacted, String> {
    std::env::var(name)
        .map(Redacted::new)
        .map_err(|_| format!("{name} is not set"))
}

async fn run() -> Result<(), String> {
    let secret = env("TUCK_WALLET_SECRET")?;
    if secret.expose().len() < 32 {
        return Err("TUCK_WALLET_SECRET must be at least 32 characters".into());
    }
    // The error names the variable only; the words never reach a log.
    let seed = Mnemonic::parse(env("TUCK_WALLET_TEST_MNEMONIC")?.expose().trim())
        .map_err(|_| "TUCK_WALLET_TEST_MNEMONIC is not a valid BIP39 mnemonic".to_string())?
        .to_seed("");
    let addr: SocketAddr = std::env::var("TUCK_WALLET_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:8790".into())
        .parse()
        .map_err(|_| "TUCK_WALLET_ADDR is not an address".to_string())?;
    if !addr.ip().is_loopback() {
        return Err("TUCK_WALLET_ADDR must be a loopback address".into());
    }
    let state = std::env::var("TUCK_WALLET_STATE").unwrap_or_else(|_| "wallet/state".into());

    #[allow(unused_mut)]
    let mut cfg = Config::testnut(PathBuf::from(state));
    #[cfg(feature = "test-hooks")]
    {
        use wallet::service::CrashPoint;
        cfg.crash_at = match std::env::var("TUCK_WALLET_TEST_CRASH_AT").as_deref() {
            Ok("after-persist") => Some(CrashPoint::AfterPersist),
            Ok("after-mint-accept") => Some(CrashPoint::AfterMintAccept),
            Ok("after-sweep-persist") => Some(CrashPoint::AfterSweepPersist),
            Ok("after-sweep-swap") => Some(CrashPoint::AfterSweepSwap),
            Ok(other) => return Err(format!("unknown TUCK_WALLET_TEST_CRASH_AT {other:?}")),
            Err(_) => None,
        };
        cfg.crash_exits = true;
    }
    let service = Service::open(cfg, seed)
        .await
        .map_err(|e| format!("open wallet: {e:?}"))?;
    let balance = service
        .balance()
        .await
        .map_err(|e| format!("balance: {e:?}"))?;
    tracing::info!(
        merchant_sat = balance.merchant_sat,
        owed_sat = balance.owed_sat,
        %addr,
        "wallet listening"
    );
    let service = Arc::new(service);
    // Change unclaimed after its 7-day window goes back to the merchant even
    // if nobody asks for it again. The first tick fires at once.
    let sweeper = Arc::clone(&service);
    tokio::spawn(async move {
        let mut every = tokio::time::interval(std::time::Duration::from_secs(3600));
        loop {
            every.tick().await;
            match sweeper.sweep_expired().await {
                Ok(s) if s.swept + s.redeemed > 0 => tracing::info!(
                    swept = s.swept,
                    swept_sat = s.swept_sat,
                    redeemed = s.redeemed,
                    "expired change swept"
                ),
                Ok(_) => {}
                Err(e) => tracing::warn!("sweep: {e:?}"),
            }
        }
    });
    let app = wallet::http::router(service, secret);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("bind: {e}"))?;
    axum::serve(listener, app).await.map_err(|e| e.to_string())
}

/// Creates `path` (it must not exist) holding 12 words from the OS RNG.
fn new_test_mnemonic(path: &str) -> Result<(), String> {
    use std::io::{Read, Write};
    use std::os::unix::fs::OpenOptionsExt;
    let mut entropy = [0u8; 16];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut entropy))
        .map_err(|e| format!("random: {e}"))?;
    let words = Mnemonic::from_entropy(&entropy).map_err(|e| e.to_string())?;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .and_then(|mut f| f.write_all(words.to_string().as_bytes()))
        .map_err(|e| format!("{path}: {e}"))
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let [cmd, path] = args.as_slice() {
        if cmd == "new-test-mnemonic" {
            return match new_test_mnemonic(path) {
                Ok(()) => ExitCode::SUCCESS,
                Err(e) => {
                    eprintln!("wallet: {e}");
                    ExitCode::FAILURE
                }
            };
        }
    }
    // CDK logs at debug and trace with request details; keep it at warn.
    let filter = Targets::new()
        .with_target("wallet", Level::INFO)
        .with_default(Level::WARN);
    tracing_subscriber::registry()
        .with(tracing_subscriber::fmt::layer())
        .with(filter)
        .init();
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            tracing::error!("{e}");
            ExitCode::FAILURE
        }
    }
}
