use std::future::Future;
use std::time::Duration;

use nostr::nips::nip17::{extract_relay_list, InboxRelayList, PrivateDirectMessageBuilder};
use nostr_sdk::prelude::*;

use crate::checkout::{Checkout, OrderRequest};
use crate::command;
use crate::config::Relays;
use crate::store::Store;
use crate::worker::Worker;
use crate::BoxError;

/// The backfill re-reads this many seconds before the cursor. Relays deliver
/// out of order and clocks drift; the durable dedupe absorbs the overlap.
pub const BACKFILL_SLACK_SECS: u64 = 600;

/// Bound on each relay step of a DM: the inbox lookup, connecting to an
/// inbox relay and waiting for its `OK`.
const DM_STEP: Duration = Duration::from_secs(5);

/// What [`Bot::handle`] did with one event. Tests assert on it.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Ignored(&'static str),
    Duplicate,
    Linked(String),
    CheckoutSent,
    Failed,
}

pub struct Bot<C> {
    client: Client,
    relays: Relays,
    keys: Keys,
    store: Store,
    worker: Worker,
    checkout: C,
}

impl<C: Checkout> Bot<C> {
    /// Connects to relays that already passed the allowlist in [`Relays`].
    pub async fn connect(
        relays: &Relays,
        keys: Keys,
        store: Store,
        worker: Worker,
        checkout: C,
    ) -> Result<Self, BoxError> {
        let client = Client::default();
        for url in relays.urls() {
            client.add_relay(url.as_str()).await?;
        }
        client.connect().and_wait(Duration::from_secs(5)).await;
        let bot = Self {
            client,
            relays: relays.clone(),
            keys,
            store,
            worker,
            checkout,
        };
        bot.publish_inbox_relays().await;
        Ok(bot)
    }

    /// NIP-17 kind 10050: tells clients where to send the bot DMs. Published
    /// to the configured relays only. A failure is logged, not fatal: DMs
    /// from the bot do not depend on it.
    async fn publish_inbox_relays(&self) {
        let list: Result<Vec<RelayUrl>, _> = self
            .relays
            .urls()
            .iter()
            .map(|u| RelayUrl::parse(u.as_str()))
            .collect();
        let sent = match list.map_err(BoxError::from).and_then(|list| {
            InboxRelayList::new(list)
                .into_event_builder()
                .finalize(&self.keys)
                .map_err(BoxError::from)
        }) {
            Ok(event) => self.send_to(&event, self.relays.urls()).await,
            Err(e) => Err(e),
        };
        if let Err(e) = sent {
            eprintln!("inbox relay list not published: {e}");
        }
    }

    /// Sends to exactly `urls`, never to every relay in the pool (which also
    /// holds recipients' inbox relays). Ok if at least one relay accepted.
    async fn send_to(&self, event: &Event, urls: &[Url]) -> Result<(), BoxError> {
        let out = self
            .client
            .send_event(event)
            .to(urls.iter().map(Url::as_str))
            .ok_timeout(DM_STEP)
            .await?;
        if out.success.is_empty() {
            return Err(format!("no relay accepted it ({} failed)", out.failed.len()).into());
        }
        Ok(())
    }

    /// The recipient's NIP-17 inbox relays that pass the bot's relay
    /// allowlist, or the configured relays if they list none.
    async fn inbox_relays(&self, user: PublicKey) -> Vec<Url> {
        let filter = Filter::new().author(user).kind(Kind::InboxRelays).limit(1);
        let listed: Vec<Url> = match self.client.fetch_events(filter).timeout(DM_STEP).await {
            Ok(events) => events
                .into_iter()
                .max_by_key(|e| e.created_at)
                .map(|e| {
                    extract_relay_list(&e)
                        .filter_map(|r| Url::parse(r.as_str()).ok())
                        .filter(|u| self.relays.permits(u))
                        .collect()
                })
                .unwrap_or_default(),
            Err(e) => {
                eprintln!("inbox relay lookup failed: {e}");
                vec![]
            }
        };
        if listed.is_empty() {
            return self.relays.urls().to_vec();
        }
        listed
    }

    /// Delivers a gift wrap to the recipient's inbox relays, connecting to
    /// any the bot is not on yet as write-only, so they never receive the
    /// bot's subscriptions.
    async fn send_private(&self, to: PublicKey, wrap: &Event) -> Result<(), BoxError> {
        let urls = self.inbox_relays(to).await;
        for url in &urls {
            if self.relays.urls().contains(url) {
                continue;
            }
            self.client
                .add_relay(url.as_str())
                .capabilities(RelayCapabilities::WRITE)
                .connect_timeout(DM_STEP)
                .await?;
            // A relay that is down shows up as a failure in send_to.
            let _ = self.client.try_connect_relay(url.as_str(), DM_STEP).await;
        }
        self.send_to(wrap, &urls).await
    }

    pub fn public_key(&self) -> PublicKey {
        self.keys.public_key()
    }

    /// Subscribes from the stored cursor (or from now on first start) and
    /// handles mentions one at a time until `stop` resolves. One subscription
    /// covers both the backfill and live events.
    pub async fn run(&self, stop: impl Future<Output = ()>) -> Result<(), BoxError> {
        // Taken before subscribing so no event slips between the two.
        let mut notes = self.client.notifications();
        let since = match self.store.cursor()? {
            Some(t) => Timestamp::from_secs(t.as_secs().saturating_sub(BACKFILL_SLACK_SECS)),
            None => Timestamp::now(),
        };
        let mentions = Filter::new()
            .kind(Kind::TextNote)
            .pubkey(self.public_key())
            .since(since);
        self.client.subscribe(mentions).await?;
        tokio::pin!(stop);
        loop {
            tokio::select! {
                () = &mut stop => break,
                note = notes.next() => match note {
                    Some(ClientNotification::Event { event, .. }) => {
                        self.handle(&event).await;
                    }
                    Some(_) => {}
                    None => break,
                },
            }
        }
        self.client.shutdown().await;
        Ok(())
    }

    pub async fn handle(&self, event: &Event) -> Outcome {
        let me = self.public_key();
        if event.kind != Kind::TextNote {
            return Outcome::Ignored("not a text note");
        }
        if event.pubkey == me {
            return Outcome::Ignored("own event");
        }
        // The SDK verifies relay events too; this also covers direct callers.
        if event.verify().is_err() {
            return Outcome::Ignored("bad signature");
        }
        if !event.tags.public_keys().any(|p| p == me) {
            return Outcome::Ignored("bot not tagged");
        }
        let Some(cmd) = command::parse(&event.content) else {
            return Outcome::Ignored("no command");
        };
        match self.store.claim(&event.id) {
            Ok(true) => {}
            Ok(false) => return Outcome::Duplicate,
            Err(e) => {
                eprintln!("store claim failed for {}: {e}", event.id);
                return Outcome::Failed;
            }
        }
        if let Err(e) = self.store.advance(event.created_at) {
            eprintln!("cursor update failed: {e}");
        }
        match cmd.alias {
            None => self.free_link(event, &cmd.url).await,
            Some(alias) => self.alias_checkout(event, cmd.url, alias).await,
        }
    }

    async fn free_link(&self, event: &Event, url: &str) -> Outcome {
        match self.worker.create_link(url).await {
            Ok(code) => {
                let short = self.worker.short_url(&code);
                let text = format!(
                    "{short} now redirects to {url}\n\n\
                     This reply is public: anyone can see the short link and where it goes."
                );
                self.reply(event, text).await;
                Outcome::Linked(short)
            }
            Err(e) => {
                eprintln!("create link for {}: {e}", event.id);
                let text = "Tuck could not shorten that link. \
                            Check that it starts with https:// and try again.";
                self.reply(event, text.into()).await;
                Outcome::Failed
            }
        }
    }

    async fn alias_checkout(&self, event: &Event, url: String, alias: String) -> Outcome {
        let order = OrderRequest {
            url,
            alias,
            requester: event.pubkey,
        };
        let capability = match self.checkout.create_order(&order).await {
            Ok(capability) => capability,
            Err(e) => {
                eprintln!("create order for {}: {e}", event.id);
                let text = "Custom aliases are not available right now. \
                            Send `shorten <url>` without an alias for a free link.";
                self.reply(event, text.into()).await;
                return Outcome::Failed;
            }
        };
        let private = format!(
            "Checkout for the alias \"{}\" (to {}):\n{capability}\n\n\
             Anyone holding this link can complete the checkout, so keep it private.",
            order.alias, order.url
        );
        // The capability exists only inside this gift wrap; the public reply
        // below never contains it.
        let sent =
            match PrivateDirectMessageBuilder::new(event.pubkey, private).finalize(&self.keys) {
                Ok(wrap) => self.send_private(event.pubkey, &wrap).await,
                Err(e) => Err(e.into()),
            };
        if let Err(e) = sent {
            eprintln!("private message for {} failed: {e}", event.id);
            let text = "Tuck could not send you a private message. Try again later.";
            self.reply(event, text.into()).await;
            return Outcome::Failed;
        }
        let text = "Check your DMs: the checkout for your custom alias \
                    was sent as a private message (NIP-17).";
        self.reply(event, text.into()).await;
        Outcome::CheckoutSent
    }

    /// Public kind-1 reply threaded with NIP-10 `e` (root) and `p` tags.
    async fn reply(&self, to: &Event, text: String) {
        let built = Tag::parse(["e", &to.id.to_hex(), "", "root"])
            .map_err(BoxError::from)
            .and_then(|root| {
                EventBuilder::new(Kind::TextNote, text)
                    .tag(root)
                    .tag(Tag::public_key(to.pubkey))
                    .finalize(&self.keys)
                    .map_err(BoxError::from)
            });
        let sent = match built {
            Ok(reply) => self.send_to(&reply, self.relays.urls()).await,
            Err(e) => Err(e),
        };
        if let Err(e) = sent {
            eprintln!("reply to {} failed: {e}", to.id);
        }
    }
}
