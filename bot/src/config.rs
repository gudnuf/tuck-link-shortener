use std::net::IpAddr;

use url::{Host, Url};

use crate::BoxError;

/// Setting this to `1` lets the bot use a relay that is not on loopback.
/// Publishing to public relays needs the human's approval first.
pub const ALLOW_PUBLIC_RELAYS: &str = "TUCK_BOT_ALLOW_PUBLIC_RELAYS";

/// Relay URLs that passed the allowlist. The fields are private so the bot
/// can only be handed relays that went through [`Relays::parse`].
#[derive(Debug, Clone)]
pub struct Relays {
    urls: Vec<Url>,
    allow_public: bool,
}

impl Relays {
    /// Parses a comma-separated list. Each entry must be `ws://` or `wss://`
    /// on a loopback host unless `allow_public` is set.
    pub fn parse(raw: &str, allow_public: bool) -> Result<Self, BoxError> {
        let mut urls = Vec::new();
        for entry in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let url = Url::parse(entry).map_err(|e| format!("relay {entry:?}: {e}"))?;
            if !matches!(url.scheme(), "ws" | "wss") {
                return Err(format!("relay {entry:?}: scheme must be ws or wss").into());
            }
            if !allow_public && !is_loopback(&url) {
                return Err(format!(
                    "relay {entry:?} is not on localhost; set {ALLOW_PUBLIC_RELAYS}=1 to allow it"
                )
                .into());
            }
            urls.push(url);
        }
        if urls.is_empty() {
            return Err("no relay given".into());
        }
        Ok(Self { urls, allow_public })
    }

    pub fn urls(&self) -> &[Url] {
        &self.urls
    }

    /// Whether the bot may write to `url`, a relay it did not choose (a
    /// recipient's NIP-17 inbox). Same rule as the configured list.
    pub fn permits(&self, url: &Url) -> bool {
        matches!(url.scheme(), "ws" | "wss") && (self.allow_public || is_loopback(url))
    }
}

/// The Worker origin. The bot sends its bearer secret there, so plain http
/// is allowed only on loopback.
pub fn worker_url(raw: &str) -> Result<Url, BoxError> {
    let url = Url::parse(raw).map_err(|e| format!("TUCK_BOT_WORKER {raw:?}: {e}"))?;
    match url.scheme() {
        "https" => Ok(url),
        "http" if is_loopback(&url) => Ok(url),
        _ => {
            Err(format!("TUCK_BOT_WORKER {raw:?} must use https unless it is on localhost").into())
        }
    }
}

fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(d)) => d.eq_ignore_ascii_case("localhost"),
        Some(Host::Ipv4(ip)) => IpAddr::V4(ip).is_loopback(),
        Some(Host::Ipv6(ip)) => IpAddr::V6(ip).is_loopback(),
        None => false,
    }
}

/// Everything the binary reads from the environment. No `Debug`: it holds
/// the mnemonic.
pub struct Config {
    pub relays: Relays,
    pub worker: Url,
    pub db_path: String,
    pub mnemonic: String,
    /// The Worker's `BOT_SECRET`. Without it, alias requests are declined.
    pub bot_secret: Option<String>,
}

impl Config {
    pub fn from_env() -> Result<Self, BoxError> {
        let var = |name: &str| std::env::var(name).map_err(|_| format!("{name} is not set"));
        let allow_public = std::env::var(ALLOW_PUBLIC_RELAYS).is_ok_and(|v| v == "1");
        Ok(Self {
            relays: Relays::parse(&var("TUCK_BOT_RELAYS")?, allow_public)?,
            worker: worker_url(
                &std::env::var("TUCK_BOT_WORKER")
                    .unwrap_or_else(|_| "http://localhost:8787".into()),
            )?,
            db_path: std::env::var("TUCK_BOT_DB").unwrap_or_else(|_| "bot-state.sqlite".into()),
            // The wallet reads the same variable, so both derive from one root.
            mnemonic: var("TUCK_WALLET_TEST_MNEMONIC")?,
            bot_secret: std::env::var("TUCK_BOT_SECRET")
                .ok()
                .filter(|s| !s.is_empty()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_relays_are_accepted() {
        let r = Relays::parse("ws://127.0.0.1:7777, ws://localhost:1,ws://[::1]:2", false).unwrap();
        assert_eq!(r.urls().len(), 3);
    }

    #[test]
    fn non_localhost_relay_is_refused_without_the_flag() {
        for raw in [
            "wss://relay.damus.io",
            "ws://localhost.evil.example",
            "ws://10.0.0.1:7777",
            "ws://127.0.0.1:1,wss://nos.lol",
        ] {
            let err = Relays::parse(raw, false).unwrap_err().to_string();
            assert!(err.contains(ALLOW_PUBLIC_RELAYS), "{raw}: {err}");
        }
    }

    #[test]
    fn non_localhost_relay_is_accepted_with_the_flag() {
        assert_eq!(
            Relays::parse("wss://relay.damus.io", true)
                .unwrap()
                .urls()
                .len(),
            1
        );
    }

    #[test]
    fn worker_must_be_https_unless_on_loopback() {
        for ok in [
            "https://tuck.example",
            "https://203.0.113.7:8443",
            "http://localhost:8787",
            "http://127.0.0.1:8787",
            "http://[::1]:8787",
        ] {
            assert!(worker_url(ok).is_ok(), "{ok}");
        }
        for bad in [
            "http://tuck.example",
            "http://localhost.evil.example",
            "http://10.0.0.1:8787",
            "ftp://localhost",
            "not a url",
        ] {
            let err = worker_url(bad).unwrap_err().to_string();
            assert!(err.contains("TUCK_BOT_WORKER"), "{bad}: {err}");
        }
    }

    #[test]
    fn inbox_relays_follow_the_same_allowlist() {
        let local = Relays::parse("ws://127.0.0.1:1", false).unwrap();
        let open = Relays::parse("ws://127.0.0.1:1", true).unwrap();
        let url = |s: &str| Url::parse(s).unwrap();
        assert!(local.permits(&url("ws://localhost:2")));
        assert!(!local.permits(&url("wss://relay.damus.io")));
        assert!(!local.permits(&url("http://localhost:2")));
        assert!(open.permits(&url("wss://relay.damus.io")));
    }

    #[test]
    fn non_websocket_and_empty_lists_are_refused() {
        assert!(Relays::parse("http://localhost:7777", false).is_err());
        assert!(Relays::parse(" , ", false).is_err());
    }
}
