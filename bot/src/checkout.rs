use std::future::Future;

use nostr_sdk::prelude::PublicKey;

/// What the bot asks the order service for when a mention names an alias.
#[derive(Debug, Clone)]
pub struct OrderRequest {
    pub url: String,
    pub alias: String,
    pub requester: PublicKey,
}

/// Creates a paid-alias order and returns its checkout capability URL. The
/// URL is a bearer secret: the bot sends it only inside a NIP-17 gift wrap.
pub trait Checkout: Send + Sync {
    fn create_order(
        &self,
        order: &OrderRequest,
    ) -> impl Future<Output = Result<String, String>> + Send;
}

/// Used until the Worker's order endpoint (p2-worker lane) exists: every
/// alias request is declined in public, with nothing secret to leak.
pub struct Unavailable;

impl Checkout for Unavailable {
    async fn create_order(&self, _order: &OrderRequest) -> Result<String, String> {
        Err("custom aliases are not available yet".into())
    }
}
