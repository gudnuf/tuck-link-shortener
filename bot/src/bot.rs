use std::future::Future;
use std::time::Duration;

use nostr::nips::nip17::PrivateDirectMessageBuilder;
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
        Ok(Self {
            client,
            keys,
            store,
            worker,
            checkout,
        })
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
                Ok(wrap) => self
                    .client
                    .send_event(&wrap)
                    .await
                    .map(|_| ())
                    .map_err(BoxError::from),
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
            Ok(reply) => self
                .client
                .send_event(&reply)
                .await
                .map(|_| ())
                .map_err(BoxError::from),
            Err(e) => Err(e),
        };
        if let Err(e) = sent {
            eprintln!("reply to {} failed: {e}", to.id);
        }
    }
}
