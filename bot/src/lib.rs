//! Tuck's Nostr bot: `shorten <url> [alias]` mentions become short links.
//! A free link is answered in public; an alias request gets its checkout
//! capability only inside a NIP-17 gift wrap.

pub mod bot;
pub mod checkout;
pub mod command;
pub mod config;
pub mod identity;
pub mod store;
pub mod worker;

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;
