//! The bot binary refuses unsafe configuration before it opens any
//! connection. No relay or Worker is started: the process must exit first.

use std::process::Command;
use std::time::{Duration, Instant};

fn run_bot(worker: &str) -> std::process::Output {
    let state = tempfile::tempdir().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_bot"))
        .env_clear()
        .env("TUCK_BOT_RELAYS", "ws://127.0.0.1:9")
        .env("TUCK_BOT_WORKER", worker)
        .env("TUCK_BOT_DB", state.path().join("b.sqlite"))
        .env(
            "TUCK_WALLET_TEST_MNEMONIC",
            bip39::Mnemonic::generate(12).unwrap().to_string(),
        )
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            let _ = child.kill();
            panic!("bot kept running with TUCK_BOT_WORKER={worker}");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    child.wait_with_output().unwrap()
}

#[test]
fn plain_http_worker_off_loopback_is_refused_at_startup() {
    let out = run_bot("http://tuck.example");
    assert!(!out.status.success());
    let err = String::from_utf8_lossy(&out.stderr);
    assert!(err.contains("TUCK_BOT_WORKER"), "{err}");
    assert!(err.contains("https"), "{err}");
}
