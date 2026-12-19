use nostr::nips::nip06::FromMnemonic;
use nostr_sdk::prelude::Keys;

use crate::BoxError;

/// Derives the bot's Nostr key from the shared BIP39 root with NIP-06 at
/// `m/44'/1237'/0'/0/0` (nostr 0.45.11 `Keys::from_mnemonic`, account 0).
/// The wallet seeds CDK from the BIP39 seed itself; Nostr only ever gets this
/// derived child, so no raw key serves both roles.
pub fn nostr_keys(mnemonic: &str) -> Result<Keys, BoxError> {
    // The parser's error text can quote input words, so it is dropped.
    Keys::from_mnemonic(mnemonic.trim(), None).map_err(|_| "mnemonic is not valid BIP39".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    // The public test vector printed in NIP-06; it holds no funds.
    #[test]
    fn matches_nip06_vector() {
        let keys = nostr_keys(
            "leader monkey parrot ring guide accident before fence cannon height naive bean",
        )
        .unwrap();
        assert_eq!(
            keys.public_key().to_hex(),
            "17162c921dc4d2518f9a101db33695df1afb56ab82f5ff3e5da6eec3ca5cd917"
        );
    }

    #[test]
    fn invalid_mnemonic_is_rejected_without_echoing_it() {
        let err = nostr_keys(&"secretword ".repeat(12))
            .unwrap_err()
            .to_string();
        assert!(!err.contains("secretword"));
    }
}
