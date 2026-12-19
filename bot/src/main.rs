use bot::bot::Bot;
use bot::checkout::Unavailable;
use bot::config::Config;
use bot::store::Store;
use bot::worker::Worker;
use bot::{identity, BoxError};
use nostr_sdk::prelude::ToBech32;

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let cfg = Config::from_env()?;
    let keys = identity::nostr_keys(&cfg.mnemonic)?;
    let worker = Worker::new(&cfg.worker)?;
    let store = Store::open(&cfg.db_path)?;
    // Paid aliases wait for the Worker's order endpoint; until then they are declined.
    let bot = Bot::connect(&cfg.relays, keys, store, worker, Unavailable).await?;
    eprintln!(
        "tuck bot {} on {} relay(s)",
        bot.public_key().to_bech32()?,
        cfg.relays.urls().len()
    );
    bot.run(async {
        let _ = tokio::signal::ctrl_c().await;
    })
    .await
}
