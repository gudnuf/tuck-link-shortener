//! Bearer values: tokens, the shared secret, the mnemonic.

use std::fmt;

/// A string that must never reach a log. `Debug` prints a placeholder and
/// there is no `Display`, so `{}` does not compile and `{:?}` hides it.
#[derive(Clone, PartialEq, Eq)]
pub struct Redacted(String);

impl Redacted {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    /// The raw value, for the one place that needs it (a mint call, a
    /// response body or a constant-time compare).
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Redacted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("<redacted>")
    }
}
