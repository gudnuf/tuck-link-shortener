use bot::bot::Bot;
use bot::checkout::{Checkout, Unavailable};
use bot::config::Config;
use bot::store::Store;
use bot::worker::{Worker, WorkerCheckout};
use bot::{identity, BoxError};
use nostr_sdk::prelude::ToBech32;

async fn serve<C: Checkout>(cfg: &Config, checkout: C) -> Result<(), BoxError> {
    let keys = identity::nostr_keys(&cfg.mnemonic)?;
    let worker = Worker::new(&cfg.worker)?;
    let store = Store::open(&cfg.db_path)?;
    let bot = Bot::connect(&cfg.relays, keys, store, worker, checkout).await?;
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

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let cfg = Config::from_env()?;
    match &cfg.bot_secret {
        Some(secret) => {
            let checkout = WorkerCheckout::new(&cfg.worker, secret.clone())?;
            serve(&cfg, checkout).await
        }
        // Without the Worker's bot secret, alias requests are declined.
        None => serve(&cfg, Unavailable).await,
    }
}
