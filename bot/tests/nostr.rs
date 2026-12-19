//! The bot against a real local relay (nostr-rs-relay, one per test, temp
//! database, free port). Identities are generated per run. Two tests also
//! need the paid stack that `npm run test:nostr` starts (a paid-mode Worker,
//! the wallet service on Testnut and a funded payer). Without its variables
//! they print why and pass, so a bare `cargo test --workspace` stays green.

use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bot::bot::{Bot, Outcome};
use bot::checkout::{Checkout, OrderRequest};
use bot::config::Relays;
use bot::identity::nostr_keys;
use bot::store::Store;
use bot::worker::{Worker, WorkerCheckout};
use nostr_sdk::prelude::*;
use tempfile::TempDir;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;

const WAIT: Duration = Duration::from_secs(20);
// Long enough for a duplicate or backfilled event to produce a second reply.
const SETTLE: Duration = Duration::from_secs(2);

struct Relay {
    child: Child,
    url: String,
    _dir: TempDir,
}

impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn start_relay() -> Relay {
    let dir = tempfile::tempdir().unwrap();
    let port = free_port();
    let config = dir.path().join("config.toml");
    std::fs::write(
        &config,
        format!(
            "[info]\nrelay_url = \"ws://127.0.0.1:{port}/\"\n\
             [database]\ndata_directory = \"{}\"\n\
             [network]\naddress = \"127.0.0.1\"\nport = {port}\n",
            dir.path().display()
        ),
    )
    .unwrap();
    let bin = std::env::var("TUCK_NOSTR_RELAY").unwrap_or_else(|_| "nostr-rs-relay".into());
    let child = Command::new(&bin)
        .arg("--config")
        .arg(&config)
        .current_dir(dir.path())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap_or_else(|e| panic!("cannot start {bin} (run inside `nix develop`): {e}"));
    let deadline = Instant::now() + WAIT;
    while TcpStream::connect(("127.0.0.1", port)).is_err() {
        assert!(Instant::now() < deadline, "relay did not listen on {port}");
        std::thread::sleep(Duration::from_millis(50));
    }
    Relay {
        child,
        url: format!("ws://127.0.0.1:{port}"),
        _dir: dir,
    }
}

fn disposable_mnemonic() -> String {
    bip39::Mnemonic::generate(12).unwrap().to_string()
}

fn random_hex() -> String {
    Keys::generate().public_key().to_hex()[..16].to_string()
}

/// Records every order and hands back one fixed capability.
#[derive(Clone)]
struct Stub {
    capability: String,
    calls: Arc<Mutex<Vec<OrderRequest>>>,
}

impl Stub {
    fn new() -> Self {
        Self {
            capability: format!("http://127.0.0.1:9/checkout/cap-{}", random_hex()),
            calls: Arc::default(),
        }
    }

    fn calls(&self) -> Vec<OrderRequest> {
        self.calls.lock().unwrap().clone()
    }
}

impl Checkout for Stub {
    async fn create_order(&self, order: &OrderRequest) -> Result<String, String> {
        self.calls.lock().unwrap().push(order.clone());
        Ok(self.capability.clone())
    }
}

struct Running<C: Checkout + 'static = Stub> {
    bot: Arc<Bot<C>>,
    stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

impl Running<Stub> {
    async fn start(relays: &[&str], db: &Path, mnemonic: &str, worker: &str, stub: &Stub) -> Self {
        Self::with(relays, db, mnemonic, worker, stub.clone()).await
    }
}

impl<C: Checkout + 'static> Running<C> {
    async fn with(relays: &[&str], db: &Path, mnemonic: &str, worker: &str, checkout: C) -> Self {
        let relays = Relays::parse(&relays.join(","), false).unwrap();
        let bot = Bot::connect(
            &relays,
            nostr_keys(mnemonic).unwrap(),
            Store::open(db.to_str().unwrap()).unwrap(),
            Worker::new(&Url::parse(worker).unwrap()).unwrap(),
            checkout,
        )
        .await
        .unwrap();
        let bot = Arc::new(bot);
        let (stop, stopped) = oneshot::channel();
        let runner = Arc::clone(&bot);
        let task = tokio::spawn(async move {
            runner
                .run(async {
                    let _ = stopped.await;
                })
                .await
                .unwrap();
        });
        // Let the subscription reach the relay before the test publishes.
        tokio::time::sleep(Duration::from_millis(500)).await;
        Self { bot, stop, task }
    }

    async fn stop(self) {
        let _ = self.stop.send(());
        self.task.await.unwrap();
    }
}

async fn client(relays: &[&str]) -> Client {
    let client = Client::default();
    for r in relays {
        client.add_relay(*r).await.unwrap();
    }
    client.connect().and_wait(Duration::from_secs(5)).await;
    client
}

fn mention(from: &Keys, bot: PublicKey, text: &str) -> Event {
    EventBuilder::new(
        Kind::TextNote,
        format!("nostr:{} {text}", bot.to_bech32().unwrap()),
    )
    .tag(Tag::public_key(bot))
    .finalize(from)
    .unwrap()
}

async fn fetch(client: &Client, filter: Filter) -> Vec<Event> {
    let events = client
        .fetch_events(filter)
        .timeout(Duration::from_secs(2))
        .await
        .unwrap();
    events.into_iter().collect()
}

async fn replies(client: &Client, bot: PublicKey, to: EventId) -> Vec<Event> {
    fetch(
        client,
        Filter::new().author(bot).kind(Kind::TextNote).event(to),
    )
    .await
}

async fn wait_for_reply(client: &Client, bot: PublicKey, to: EventId) -> Event {
    let deadline = Instant::now() + WAIT;
    loop {
        if let Some(reply) = replies(client, bot, to).await.into_iter().next() {
            return reply;
        }
        assert!(Instant::now() < deadline, "no reply to {to}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

const NO_WORKER: &str = "http://127.0.0.1:9";

/// The variables `npm run test:nostr` sets, or `None` (with a message) so
/// the test can return early instead of failing outside the harness.
fn harness(names: &[&str], test: &str) -> Option<Vec<String>> {
    let values: Option<Vec<String>> = names.iter().map(|n| std::env::var(n).ok()).collect();
    if values.is_none() {
        eprintln!(
            "skipped {test}: needs {} from `nix develop -c npm run test:nostr`",
            names.join(", ")
        );
    }
    values
}

#[tokio::test]
async fn free_link_reply_redirects_and_counts() {
    let Some(env) = harness(
        &["TUCK_BOT_TEST_WORKER"],
        "free_link_reply_redirects_and_counts",
    ) else {
        return;
    };
    let worker = env[0].clone();
    let relay = start_relay();
    let state = tempfile::tempdir().unwrap();
    let stub = Stub::new();
    let bot = Running::start(
        &[&relay.url],
        &state.path().join("b.sqlite"),
        &disposable_mnemonic(),
        &worker,
        &stub,
    )
    .await;
    let bot_pk = bot.bot.public_key();
    let alice = Keys::generate();
    let user = client(&[&relay.url]).await;

    let dest = format!("https://example.com/nostr-{}", random_hex());
    let ask = mention(&alice, bot_pk, &format!("shorten {dest}"));
    user.send_event(&ask).await.unwrap();
    let reply = wait_for_reply(&user, bot_pk, ask.id).await;

    // Threaded to the mention and its author, and says the link is public.
    assert!(reply.tags.event_ids().any(|id| id == ask.id));
    assert!(reply.tags.public_keys().any(|p| p == alice.public_key()));
    assert!(reply.content.contains("public"), "{}", reply.content);
    let short = reply
        .content
        .split_whitespace()
        .find(|w| w.starts_with(&format!("{worker}/")))
        .unwrap_or_else(|| panic!("no short URL in {:?}", reply.content))
        .to_string();
    assert!(reply.content.contains(&dest));

    let http = bot::worker::http_client().unwrap();
    assert_eq!(clicks(&http, &worker, &short).await, 0);
    let res = http.get(&short).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 302);
    assert_eq!(res.headers()["location"].to_str().unwrap(), dest);
    assert_eq!(clicks(&http, &worker, &short).await, 1);
    assert!(stub.calls().is_empty());
    bot.stop().await;
}

/// Reads the click count for `short` from the home page list: the row's
/// `data-count` cell follows its `data-short-url` cell.
async fn clicks(http: &reqwest::Client, worker: &str, short: &str) -> u64 {
    let page = http
        .get(format!("{worker}/"))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    let at = page
        .find(&format!(">{short}<"))
        .expect("row for the short link");
    let rest = &page[at..];
    let cell = &rest[rest.find("data-count").expect("data-count cell")..];
    let text = &cell[cell.find('>').unwrap() + 1..];
    text[..text.find('<').unwrap()].trim().parse().unwrap()
}

#[tokio::test]
async fn alias_checkout_goes_only_to_a_private_message() {
    let relay = start_relay();
    let state = tempfile::tempdir().unwrap();
    let stub = Stub::new();
    let bot = Running::start(
        &[&relay.url],
        &state.path().join("b.sqlite"),
        &disposable_mnemonic(),
        NO_WORKER,
        &stub,
    )
    .await;
    let bot_pk = bot.bot.public_key();
    let alice = Keys::generate();
    let user = client(&[&relay.url]).await;

    let ask = mention(&alice, bot_pk, "shorten https://example.com/paid launch");
    user.send_event(&ask).await.unwrap();
    let reply = wait_for_reply(&user, bot_pk, ask.id).await;
    assert!(
        reply.content.contains("Check your DMs"),
        "{}",
        reply.content
    );

    let calls = stub.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].alias, "launch");
    assert_eq!(calls[0].url, "https://example.com/paid");
    assert_eq!(calls[0].requester, alice.public_key());

    // Exactly one gift wrap for Alice; only her key opens it, and it carries
    // the capability, sealed by the bot.
    let wraps = fetch(
        &user,
        Filter::new()
            .kind(Kind::GiftWrap)
            .pubkey(alice.public_key()),
    )
    .await;
    assert_eq!(wraps.len(), 1);
    let opened = UnwrappedGift::from_gift_wrap(&alice, &wraps[0]).unwrap();
    assert_eq!(opened.sender, bot_pk);
    assert_eq!(opened.rumor.kind, Kind::PrivateDirectMessage);
    assert!(opened.rumor.content.contains(&stub.capability));
    assert!(UnwrappedGift::from_gift_wrap(&Keys::generate(), &wraps[0]).is_err());

    // Nothing stored on the relay shows the capability in clear text.
    let everything = fetch(&user, Filter::new()).await;
    assert!(everything.len() >= 3, "mention, reply and wrap expected");
    for event in &everything {
        assert!(
            !event.as_json().contains(&stub.capability),
            "leaked in kind {}",
            event.kind
        );
    }
    bot.stop().await;
}

async fn wraps_for(relay: &str, to: PublicKey) -> Vec<Event> {
    fetch(
        &client(&[relay]).await,
        Filter::new().kind(Kind::GiftWrap).pubkey(to),
    )
    .await
}

fn relay_urls(event: &Event) -> Vec<RelayUrl> {
    nostr::nips::nip17::extract_relay_list(event).collect()
}

fn inbox_list(from: &Keys, relays: &[&str]) -> Event {
    EventBuilder::new(Kind::InboxRelays, "")
        .tags(relays.iter().map(|r| Tag::parse(["relay", r]).unwrap()))
        .finalize(from)
        .unwrap()
}

/// NIP-17: the bot advertises its DM relays on the relays it was given, and
/// sends a gift wrap to the relays the recipient lists in kind 10050.
#[tokio::test]
async fn dm_goes_to_the_recipients_inbox_relays() {
    let (a, b) = (start_relay(), start_relay());
    let state = tempfile::tempdir().unwrap();
    let stub = Stub::new();
    // The bot is configured with relay A only.
    let bot = Running::start(
        &[&a.url],
        &state.path().join("b.sqlite"),
        &disposable_mnemonic(),
        NO_WORKER,
        &stub,
    )
    .await;
    let bot_pk = bot.bot.public_key();
    let on_a = client(&[&a.url]).await;

    // Its own kind 10050 lists A and was published to A, not B.
    let own = Filter::new().author(bot_pk).kind(Kind::InboxRelays);
    let lists = fetch(&on_a, own.clone()).await;
    assert_eq!(lists.len(), 1);
    assert_eq!(relay_urls(&lists[0]), [RelayUrl::parse(&a.url).unwrap()]);
    assert!(fetch(&client(&[&b.url]).await, own).await.is_empty());

    // Alice reads DMs on B and says so on A, where the bot looks.
    let alice = Keys::generate();
    on_a.send_event(&inbox_list(&alice, &[&b.url]))
        .await
        .unwrap();
    let ask = mention(&alice, bot_pk, "shorten https://example.com/inbox inboxed");
    on_a.send_event(&ask).await.unwrap();
    let reply = wait_for_reply(&on_a, bot_pk, ask.id).await;
    assert!(
        reply.content.contains("Check your DMs"),
        "{}",
        reply.content
    );

    let on_b = wraps_for(&b.url, alice.public_key()).await;
    assert_eq!(on_b.len(), 1, "gift wrap on Alice's inbox relay B");
    let opened = UnwrappedGift::from_gift_wrap(&alice, &on_b[0]).unwrap();
    assert!(opened.rumor.content.contains(&stub.capability));
    assert!(
        wraps_for(&a.url, alice.public_key()).await.is_empty(),
        "nothing for Alice on A, which she did not list"
    );
    // The public reply stays on the configured relay.
    assert!(replies(&client(&[&b.url]).await, bot_pk, ask.id)
        .await
        .is_empty());

    // Bob lists only a relay off loopback. With public relays not allowed,
    // the bot ignores it and falls back to its configured relay A.
    let bob = Keys::generate();
    on_a.send_event(&inbox_list(&bob, &["ws://10.255.255.1:7777"]))
        .await
        .unwrap();
    let ask = mention(&bob, bot_pk, "shorten https://example.com/inbox fallback");
    on_a.send_event(&ask).await.unwrap();
    wait_for_reply(&on_a, bot_pk, ask.id).await;
    assert_eq!(wraps_for(&a.url, bob.public_key()).await.len(), 1);
    assert!(wraps_for(&b.url, bob.public_key()).await.is_empty());
    bot.stop().await;
}

/// Every inbox relay the recipient lists is down: the DM cannot be
/// delivered, the bot says so in public, and the capability is published
/// nowhere.
#[tokio::test]
async fn undeliverable_dm_gets_a_public_reply_without_the_capability() {
    let a = start_relay();
    let down = {
        let r = start_relay();
        r.url.clone()
    };
    let state = tempfile::tempdir().unwrap();
    let stub = Stub::new();
    let bot = Running::start(
        &[&a.url],
        &state.path().join("b.sqlite"),
        &disposable_mnemonic(),
        NO_WORKER,
        &stub,
    )
    .await;
    let bot_pk = bot.bot.public_key();
    let on_a = client(&[&a.url]).await;
    let carol = Keys::generate();
    on_a.send_event(&inbox_list(&carol, &[&down]))
        .await
        .unwrap();
    let ask = mention(&carol, bot_pk, "shorten https://example.com/lost lost");
    on_a.send_event(&ask).await.unwrap();
    let reply = wait_for_reply(&on_a, bot_pk, ask.id).await;
    assert!(
        reply
            .content
            .contains("could not send you a private message"),
        "{}",
        reply.content
    );
    assert_eq!(stub.calls().len(), 1);
    for event in fetch(&on_a, Filter::new()).await {
        assert!(
            !event.as_json().contains(&stub.capability),
            "leaked in kind {}",
            event.kind
        );
    }
    // Not sent to the bot's own relay instead: Carol named where she reads.
    assert!(wraps_for(&a.url, carol.public_key()).await.is_empty());
    bot.stop().await;
}

#[tokio::test]
async fn same_event_twice_and_via_two_relays_gets_one_reply() {
    let (a, b) = (start_relay(), start_relay());
    let state = tempfile::tempdir().unwrap();
    let stub = Stub::new();
    let bot = Running::start(
        &[&a.url, &b.url],
        &state.path().join("b.sqlite"),
        &disposable_mnemonic(),
        NO_WORKER,
        &stub,
    )
    .await;
    let bot_pk = bot.bot.public_key();
    let alice = Keys::generate();

    let ask = mention(&alice, bot_pk, "shorten https://example.com/dup twice");
    client(&[&a.url, &b.url])
        .await
        .send_event(&ask)
        .await
        .unwrap();
    // A second, separate connection sends the identical event to relay A again.
    client(&[&a.url]).await.send_event(&ask).await.unwrap();

    let user = client(&[&a.url, &b.url]).await;
    wait_for_reply(&user, bot_pk, ask.id).await;
    tokio::time::sleep(SETTLE).await;
    assert_eq!(replies(&user, bot_pk, ask.id).await.len(), 1);
    assert_eq!(stub.calls().len(), 1);
    // Handing the event in directly hits the durable dedupe, not just the SDK's.
    assert_eq!(bot.bot.handle(&ask).await, Outcome::Duplicate);
    bot.stop().await;
}

#[tokio::test]
async fn restart_backfills_a_missed_mention_exactly_once() {
    let relay = start_relay();
    let state = tempfile::tempdir().unwrap();
    let db = state.path().join("b.sqlite");
    let mnemonic = disposable_mnemonic();
    let stub = Stub::new();
    let alice = Keys::generate();
    let user = client(&[&relay.url]).await;

    let first = Running::start(&[&relay.url], &db, &mnemonic, NO_WORKER, &stub).await;
    let bot_pk = first.bot.public_key();
    let before = mention(&alice, bot_pk, "shorten https://example.com/one first");
    user.send_event(&before).await.unwrap();
    wait_for_reply(&user, bot_pk, before.id).await;
    first.stop().await;

    // Sent while the bot is down.
    let missed = mention(&alice, bot_pk, "shorten https://example.com/two second");
    user.send_event(&missed).await.unwrap();

    let second = Running::start(&[&relay.url], &db, &mnemonic, NO_WORKER, &stub).await;
    assert_eq!(second.bot.public_key(), bot_pk);
    wait_for_reply(&user, bot_pk, missed.id).await;
    tokio::time::sleep(SETTLE).await;
    // The backfill window re-delivers `before` too; it must not be answered again.
    assert_eq!(replies(&user, bot_pk, before.id).await.len(), 1);
    assert_eq!(replies(&user, bot_pk, missed.id).await.len(), 1);
    let aliases: Vec<String> = stub.calls().into_iter().map(|c| c.alias).collect();
    assert_eq!(aliases, ["first", "second"]);
    second.stop().await;
}

#[tokio::test]
async fn own_events_are_ignored() {
    let relay = start_relay();
    let state = tempfile::tempdir().unwrap();
    let mnemonic = disposable_mnemonic();
    let stub = Stub::new();
    let bot = Running::start(
        &[&relay.url],
        &state.path().join("b.sqlite"),
        &mnemonic,
        NO_WORKER,
        &stub,
    )
    .await;
    let bot_pk = bot.bot.public_key();

    // Another process holding the same identity mentions the bot.
    let same_identity = nostr_keys(&mnemonic).unwrap();
    let own = mention(
        &same_identity,
        bot_pk,
        "shorten https://example.com/self loop",
    );
    let user = client(&[&relay.url]).await;
    user.send_event(&own).await.unwrap();
    // A normal mention afterwards shows the bot was listening.
    let alice = Keys::generate();
    let barrier = mention(&alice, bot_pk, "shorten https://example.com/after barrier");
    user.send_event(&barrier).await.unwrap();
    wait_for_reply(&user, bot_pk, barrier.id).await;
    tokio::time::sleep(SETTLE).await;

    assert!(replies(&user, bot_pk, own.id).await.is_empty());
    let aliases: Vec<String> = stub.calls().into_iter().map(|c| c.alias).collect();
    assert_eq!(aliases, ["barrier"]);
    assert_eq!(bot.bot.handle(&own).await, Outcome::Ignored("own event"));
    bot.stop().await;
}

#[tokio::test]
async fn bad_signature_is_ignored() {
    let relay = start_relay();
    let state = tempfile::tempdir().unwrap();
    let stub = Stub::new();
    let bot = Running::start(
        &[&relay.url],
        &state.path().join("b.sqlite"),
        &disposable_mnemonic(),
        NO_WORKER,
        &stub,
    )
    .await;
    let bot_pk = bot.bot.public_key();
    let alice = Keys::generate();
    let good = mention(&alice, bot_pk, "shorten https://example.com/real alias1");

    // Content changed after signing: id and signature no longer match.
    let mut edited = good.clone();
    edited.content = edited.content.replace("real", "evil");
    // Valid id, signature taken from a different event.
    let mut forged = good.clone();
    forged.sig = mention(&alice, bot_pk, "other").sig;

    assert_eq!(
        bot.bot.handle(&edited).await,
        Outcome::Ignored("bad signature")
    );
    assert_eq!(
        bot.bot.handle(&forged).await,
        Outcome::Ignored("bad signature")
    );
    assert!(stub.calls().is_empty());
    // The real event is still handled: the forgeries did not claim its id.
    assert_eq!(bot.bot.handle(&good).await, Outcome::CheckoutSent);
    bot.stop().await;
}

#[tokio::test]
async fn non_localhost_relay_is_refused() {
    let err = Relays::parse("wss://relay.damus.io", false).unwrap_err();
    assert!(err.to_string().contains("TUCK_BOT_ALLOW_PUBLIC_RELAYS"));
}

/// The capability travels only in the gift wrap, and it works: the payer
/// helper pays it with real Testnut sats and the alias goes live.
#[tokio::test]
async fn paid_alias_dm_checkout_pays_and_redirects() {
    let names = [
        "TUCK_BOT_TEST_WORKER",
        "TUCK_BOT_TEST_SECRET",
        "TUCK_BOT_TEST_PAYER",
        "TUCK_BOT_TEST_PAYER_STATE",
    ];
    let Some(env) = harness(&names, "paid_alias_dm_checkout_pays_and_redirects") else {
        return;
    };
    let [worker, secret, payer, payer_state] = <[String; 4]>::try_from(env).unwrap();
    let relay = start_relay();
    let state = tempfile::tempdir().unwrap();
    let checkout = WorkerCheckout::new(&Url::parse(&worker).unwrap(), secret).unwrap();
    let bot = Running::with(
        &[&relay.url],
        &state.path().join("b.sqlite"),
        &disposable_mnemonic(),
        &worker,
        checkout,
    )
    .await;
    let bot_pk = bot.bot.public_key();
    let alice = Keys::generate();
    let user = client(&[&relay.url]).await;

    let alias = format!("dm-{}", &random_hex()[..8]);
    let dest = format!("https://example.com/dm-{}", random_hex());
    let ask = mention(&alice, bot_pk, &format!("shorten {dest} {alias}"));
    user.send_event(&ask).await.unwrap();
    let reply = wait_for_reply(&user, bot_pk, ask.id).await;
    assert!(
        reply.content.contains("Check your DMs"),
        "{}",
        reply.content
    );

    let wraps = fetch(
        &user,
        Filter::new()
            .kind(Kind::GiftWrap)
            .pubkey(alice.public_key()),
    )
    .await;
    assert_eq!(wraps.len(), 1);
    let opened = UnwrappedGift::from_gift_wrap(&alice, &wraps[0]).unwrap();
    assert_eq!(opened.sender, bot_pk);
    let prefix = format!("{worker}/checkout/");
    let url = opened
        .rumor
        .content
        .split_whitespace()
        .find(|w| w.starts_with(&prefix))
        .expect("checkout URL in the DM")
        .to_string();
    for event in fetch(&user, Filter::new()).await {
        assert!(
            !event.as_json().contains(&url),
            "leaked in kind {}",
            event.kind
        );
    }

    let http = bot::worker::http_client().unwrap();
    assert_eq!(
        http.get(format!("{worker}/{alias}"))
            .send()
            .await
            .unwrap()
            .status()
            .as_u16(),
        404,
        "reserved until paid"
    );
    // The helper prints amounts and states only, never the token.
    let paid = Command::new(&payer)
        .args([payer_state.as_str(), "pay", url.as_str(), "11"])
        .output()
        .unwrap();
    let out = String::from_utf8_lossy(&paid.stdout);
    assert!(out.contains(r#""state":"active""#), "payer: {out}");

    let short = format!("{worker}/{alias}");
    let res = http.get(&short).send().await.unwrap();
    assert_eq!(res.status().as_u16(), 302);
    assert_eq!(res.headers()["location"].to_str().unwrap(), dest);
    assert_eq!(clicks(&http, &worker, &short).await, 1);
    eprintln!("paid alias over NIP-17: DM checkout paid with 11 sat, {short} redirects");
    bot.stop().await;
}
