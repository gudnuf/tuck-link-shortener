//! Feasibility probe: a Durable Object that links cdk 0.18.8 and nostr 0.45.11
//! for wasm32 and calls one function from each. Never deployed.

use cdk::secret::Secret as CashuSecret;
use cdk::mint_url::MintUrl;
use cdk::nuts::Id;
use cdk::wallet::{HttpClient, MintConnector};
use nostr::nips::nip06::FromMnemonic;
use cdk::StreamExt;
use nostr::event::FinalizeEvent;
use nostr::filter::Filter;
use nostr::message::{ClientMessage, RelayMessage, SubscriptionId};
use nostr::types::Timestamp;
use nostr::event::Kind;
use nostr::key::Keys;
use nostr::nips::nip17::PrivateDirectMessageBuilder;
use nostr::nips::nip59::UnwrappedGift;
use std::str::FromStr;
use std::time::Duration;
use universal_time::{define_time_provider, Instant, MonotonicClock, SystemTime, WallClock};
use worker::*;

// nostr's Timestamp::now() calls a null function on wasm32-unknown-unknown
// until a clock is linked in. workerd's Date.now() is the only clock.
struct WorkerClock;

impl WallClock for WorkerClock {
    fn system_time(&self) -> SystemTime {
        SystemTime::from_unix_duration(Duration::from_millis(Date::now().as_millis()))
    }
}

impl MonotonicClock for WorkerClock {
    fn instant(&self) -> Instant {
        Instant::from_ticks(Duration::from_millis(Date::now().as_millis()))
    }
}

define_time_provider!(WorkerClock);

#[durable_object]
pub struct WalletProbe {
    state: State,
}

impl DurableObject for WalletProbe {
    fn new(state: State, _env: Env) -> Self {
        Self { state }
    }

    async fn fetch(&self, req: Request) -> Result<Response> {
        if req.path() == "/mint-info" {
            // CDK's stock wasm transport calls the global fetch, which workerd provides.
            let url = MintUrl::from_str("https://testnut.cashu.space")
                .map_err(|e| Error::RustError(e.to_string()))?;
            let info = HttpClient::new(url, None)
                .get_mint_info()
                .await
                .map_err(|e| Error::RustError(e.to_string()))?;
            return Response::ok(format!("mint name: {:?}", info.name));
        }
        if req.path() == "/begin" {
            // cdk-sql-common opens transactions with SQL; DO SQLite may refuse that.
            let r = self.state.storage().sql().exec("BEGIN TRANSACTION", None);
            return Response::ok(format!("BEGIN: {:?}", r.err().map(|e| e.to_string())));
        }
        if req.path() == "/relay" {
            return relay_poll().await;
        }

        // A fresh throwaway mnemonic per call; it never leaves this function.
        let mut entropy = [0u8; 16];
        getrandom::fill(&mut entropy).map_err(|e| Error::RustError(e.to_string()))?;
        let mnemonic = bip39::Mnemonic::from_entropy(&entropy)
            .map_err(|e| Error::RustError(e.to_string()))?;
        let seed = mnemonic.to_seed("");

        // NUT-13 derivation, as the wallet does for every blinded output.
        let keyset = Id::from_str("009a1f293253e41e").map_err(|e| Error::RustError(e.to_string()))?;
        let secret = CashuSecret::from_seed(&seed, keyset, 0).map_err(|e| Error::RustError(e.to_string()))?;

        // NIP-06 key from the same mnemonic, as the bot does.
        let keys = Keys::from_mnemonic(mnemonic.to_string(), None)
            .map_err(|e| Error::RustError(e.to_string()))?;

        // NIP-17 DM gift-wrapped to ourselves (NIP-44 + NIP-59), then unwrapped:
        // exercises the RNG, the clock and both secp256k1 copies on workerd.
        let wrap = PrivateDirectMessageBuilder::new(keys.public_key(), "probe")
            .finalize(&keys)
            .map_err(|e| Error::RustError(e.to_string()))?;
        let gift = UnwrappedGift::from_gift_wrap(&keys, &wrap)
            .map_err(|e| Error::RustError(e.to_string()))?;

        // DO SQLite, the storage a WalletDatabase impl would sit on.
        let sql = self.state.storage().sql();
        sql.exec("CREATE TABLE IF NOT EXISTS probe (n INTEGER)", None)?;
        sql.exec("INSERT INTO probe (n) VALUES (?)", vec![1.into()])?;

        Response::ok(format!(
            "nut13 secret bytes: {}, nip06 pubkey: {}, nip17 rumor: {:?} at {}",
            secret.as_bytes().len(),
            keys.public_key(),
            gift.rumor.content,
            gift.rumor.created_at
        ))
    }
}

/// The bot's planned alarm tick: open a socket, `REQ since`, read to EOSE, close.
async fn relay_poll() -> Result<Response> {
    let ws = WebSocket::connect("wss://relay.damus.io".parse()?).await?;
    ws.accept()?;
    let mut events = ws.events()?;
    let since = Timestamp::from_secs(Timestamp::now().as_secs() - 60);
    let filter = Filter::new().kind(Kind::TextNote).since(since).limit(3);
    let sub = SubscriptionId::new("probe");
    ws.send_with_str(ClientMessage::req(sub.clone(), vec![filter]).as_json())?;
    let mut seen = 0;
    while let Some(ev) = events.next().await {
        let WebsocketEvent::Message(msg) = ev? else { break };
        match RelayMessage::from_json(msg.text().unwrap_or_default()) {
            Ok(RelayMessage::Event { .. }) => seen += 1,
            Ok(RelayMessage::EndOfStoredEvents(_)) => break,
            _ => {}
        }
    }
    ws.send_with_str(ClientMessage::close(sub).as_json())?;
    ws.close(Some(1000), Some("done"))?;
    Response::ok(format!("events before EOSE: {seen}"))
}

#[event(fetch)]
async fn main(req: Request, env: Env, _ctx: Context) -> Result<Response> {
    let ns = env.durable_object("WALLET")?;
    let stub = ns.id_from_name("probe")?.get_stub()?;
    stub.fetch_with_request(req).await
}
