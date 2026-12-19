#![allow(clippy::redundant_closure_call)]
#![allow(clippy::needless_lifetimes)]
#![allow(clippy::match_single_binding)]
#![allow(clippy::clone_on_copy)]

#[doc = "A serialized Cashu token (V3 `cashuA` or V4 `cashuB`). Bearer value: never logged, never stored by the Worker."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct CashuToken(::std::string::String);
impl ::std::ops::Deref for CashuToken {
    type Target = ::std::string::String;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl ::std::convert::From<CashuToken> for ::std::string::String {
    fn from(value: CashuToken) -> Self {
        value.0
    }
}
impl ::std::convert::TryFrom<&str> for CashuToken {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() < 7usize {
            return Err("shorter than 7 characters".into());
        }
        if value.chars().count() > 16384usize {
            return Err("longer than 16384 characters".into());
        }
        static PATTERN: ::std::sync::LazyLock<::regress::Regex> =
            ::std::sync::LazyLock::new(|| {
                ::regress::Regex::with_flags("^cashu[AB][A-Za-z0-9_=+/-]+$", "u").unwrap()
            });
        if PATTERN.find(value).is_none() {
            return Err("doesn't match pattern \"^cashu[AB][A-Za-z0-9_=+/-]+$\"".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<::std::string::String> for CashuToken {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        ::std::convert::TryFrom::try_from(value.as_str())
    }
}
impl ::std::fmt::Display for CashuToken {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        self.0.fmt(f)
    }
}
impl ::std::str::FromStr for CashuToken {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        ::std::convert::TryFrom::try_from(value)
    }
}
impl<'de> ::serde::Deserialize<'de> for CashuToken {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::convert::TryFrom::try_from(::std::string::String::deserialize(deserializer)?)
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "GET /v1/orders/{order_id}/change, for a settled order. Idempotent: returns the same token until it is spent or expires."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(deny_unknown_fields)]
pub struct ChangeClaim {
    pub change_sat: Sat,
    #[doc = "Nullable, always present. End of the claim window; null when state is `none`."]
    #[serde(deserialize_with = "::std::option::Option::deserialize")]
    pub expires_at: ::std::option::Option<UnixSeconds>,
    pub order_id: OrderId,
    pub state: ChangeState,
    #[doc = "Nullable, always present. A token only when state is `available`, otherwise null."]
    #[serde(deserialize_with = "::std::option::Option::deserialize")]
    pub token: ::std::option::Option<CashuToken>,
}
#[doc = "available: token is claimable. none: the order had no change. spent: NUT-07 reports the change spent; the token was purged. expired: the 7-day claim window ended."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum ChangeState {
    #[serde(rename = "available")]
    Available,
    #[serde(rename = "none")]
    None,
    #[serde(rename = "spent")]
    Spent,
    #[serde(rename = "expired")]
    Expired,
}
impl ::std::convert::TryFrom<&str> for ChangeState {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for ChangeState {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::fmt::Display for ChangeState {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Available => f.write_str("available"),
            Self::None => f.write_str("none"),
            Self::Spent => f.write_str("spent"),
            Self::Expired => f.write_str("expired"),
        }
    }
}
impl ::std::str::FromStr for ChangeState {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "available" => Ok(Self::Available),
            "none" => Ok(Self::None),
            "spent" => Ok(Self::Spent),
            "expired" => Ok(Self::Expired),
            _ => Err("invalid value".into()),
        }
    }
}
#[doc = "Request-level errors, returned with a non-2xx status."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum ErrorCode {
    #[serde(rename = "unauthorized")]
    Unauthorized,
    #[serde(rename = "invalid_request")]
    InvalidRequest,
    #[serde(rename = "unknown_order")]
    UnknownOrder,
    #[serde(rename = "order_conflict")]
    OrderConflict,
    #[serde(rename = "internal")]
    Internal,
}
impl ::std::convert::TryFrom<&str> for ErrorCode {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for ErrorCode {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::fmt::Display for ErrorCode {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Unauthorized => f.write_str("unauthorized"),
            Self::InvalidRequest => f.write_str("invalid_request"),
            Self::UnknownOrder => f.write_str("unknown_order"),
            Self::OrderConflict => f.write_str("order_conflict"),
            Self::Internal => f.write_str("internal"),
        }
    }
}
impl ::std::str::FromStr for ErrorCode {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "unauthorized" => Ok(Self::Unauthorized),
            "invalid_request" => Ok(Self::InvalidRequest),
            "unknown_order" => Ok(Self::UnknownOrder),
            "order_conflict" => Ok(Self::OrderConflict),
            "internal" => Ok(Self::Internal),
            _ => Err("invalid value".into()),
        }
    }
}
#[doc = "Body of every non-2xx response."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(deny_unknown_fields)]
pub struct ErrorResponse {
    pub code: ErrorCode,
    pub message: Message,
}
#[doc = "Human-readable explanation for logs and operators. Not stable; branch on the code instead."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct Message(::std::string::String);
impl ::std::ops::Deref for Message {
    type Target = ::std::string::String;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl ::std::convert::From<Message> for ::std::string::String {
    fn from(value: Message) -> Self {
        value.0
    }
}
impl ::std::convert::TryFrom<&str> for Message {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        if value.chars().count() < 1usize {
            return Err("shorter than 1 characters".into());
        }
        if value.chars().count() > 500usize {
            return Err("longer than 500 characters".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<::std::string::String> for Message {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        ::std::convert::TryFrom::try_from(value.as_str())
    }
}
impl ::std::fmt::Display for Message {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        self.0.fmt(f)
    }
}
impl ::std::str::FromStr for Message {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        ::std::convert::TryFrom::try_from(value)
    }
}
impl<'de> ::serde::Deserialize<'de> for Message {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::convert::TryFrom::try_from(::std::string::String::deserialize(deserializer)?)
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "Settlement did not happen and the payer's token is unspent. The Worker returns the order to `reserved`."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(deny_unknown_fields)]
pub struct OrderFailed {
    pub code: SettleFailureCode,
    pub message: Message,
    pub order_id: OrderId,
    #[doc = "Optional. Present only with `mint_unavailable`."]
    #[serde(
        default,
        deserialize_with = "::json_serde::deserialize_some",
        skip_serializing_if = "::std::option::Option::is_none"
    )]
    pub retry_after_s: ::std::option::Option<::std::num::NonZeroU64>,
    pub status: OrderFailedStatus,
}
#[doc = "`OrderFailedStatus`"]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum OrderFailedStatus {
    #[serde(rename = "failed")]
    Failed,
}
impl ::std::convert::TryFrom<&str> for OrderFailedStatus {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for OrderFailedStatus {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::fmt::Display for OrderFailedStatus {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Failed => f.write_str("failed"),
        }
    }
}
impl ::std::str::FromStr for OrderFailedStatus {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "failed" => Ok(Self::Failed),
            _ => Err("invalid value".into()),
        }
    }
}
#[doc = "Idempotency key chosen by the Worker, one per order. A repeated settle with the same order_id returns the stored result."]
#[derive(:: serde :: Serialize, Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[serde(transparent)]
pub struct OrderId(::std::string::String);
impl ::std::ops::Deref for OrderId {
    type Target = ::std::string::String;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl ::std::convert::From<OrderId> for ::std::string::String {
    fn from(value: OrderId) -> Self {
        value.0
    }
}
impl ::std::convert::TryFrom<&str> for OrderId {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        static PATTERN: ::std::sync::LazyLock<::regress::Regex> =
            ::std::sync::LazyLock::new(|| {
                ::regress::Regex::with_flags("^ord_[0-9a-z]{26}$", "u").unwrap()
            });
        if PATTERN.find(value).is_none() {
            return Err("doesn't match pattern \"^ord_[0-9a-z]{26}$\"".into());
        }
        Ok(Self(value.to_string()))
    }
}
impl ::std::convert::TryFrom<::std::string::String> for OrderId {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        ::std::convert::TryFrom::try_from(value.as_str())
    }
}
impl ::std::fmt::Display for OrderId {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        self.0.fmt(f)
    }
}
impl ::std::str::FromStr for OrderId {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        ::std::convert::TryFrom::try_from(value)
    }
}
impl<'de> ::serde::Deserialize<'de> for OrderId {
    fn deserialize<D>(deserializer: D) -> ::std::result::Result<Self, D::Error>
    where
        D: ::serde::Deserializer<'de>,
    {
        ::std::convert::TryFrom::try_from(::std::string::String::deserialize(deserializer)?)
            .map_err(|e: self::error::ConversionError| {
                <D::Error as ::serde::de::Error>::custom(e.to_string())
            })
    }
}
#[doc = "The wallet holds a swap record for this order but has no final mint answer yet. The Worker keeps the order `uncertain` and asks again."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(deny_unknown_fields)]
pub struct OrderPending {
    pub order_id: OrderId,
    pub status: OrderPendingStatus,
}
#[doc = "`OrderPendingStatus`"]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum OrderPendingStatus {
    #[serde(rename = "pending")]
    Pending,
}
impl ::std::convert::TryFrom<&str> for OrderPendingStatus {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for OrderPendingStatus {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::fmt::Display for OrderPendingStatus {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Pending => f.write_str("pending"),
        }
    }
}
impl ::std::str::FromStr for OrderPendingStatus {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "pending" => Ok(Self::Pending),
            _ => Err("invalid value".into()),
        }
    }
}
#[doc = "Response to POST /v1/settle and GET /v1/orders/{order_id}, tagged by `status`."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(untagged)]
pub enum OrderResult {
    Pending(OrderPending),
    Settled(OrderSettled),
    Failed(OrderFailed),
}
impl ::std::convert::From<OrderPending> for OrderResult {
    fn from(value: OrderPending) -> Self {
        Self::Pending(value)
    }
}
impl ::std::convert::From<OrderSettled> for OrderResult {
    fn from(value: OrderSettled) -> Self {
        Self::Settled(value)
    }
}
impl ::std::convert::From<OrderFailed> for OrderResult {
    fn from(value: OrderFailed) -> Self {
        Self::Failed(value)
    }
}
#[doc = "The mint accepted the swap. received_sat = price_sat + fee_sat + change_sat."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(deny_unknown_fields)]
pub struct OrderSettled {
    pub change_sat: Sat,
    pub fee_sat: Sat,
    pub order_id: OrderId,
    pub price_sat: PriceSat,
    pub received_sat: Sat,
    pub settled_at: UnixSeconds,
    pub status: OrderSettledStatus,
}
#[doc = "`OrderSettledStatus`"]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum OrderSettledStatus {
    #[serde(rename = "settled")]
    Settled,
}
impl ::std::convert::TryFrom<&str> for OrderSettledStatus {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for OrderSettledStatus {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::fmt::Display for OrderSettledStatus {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::Settled => f.write_str("settled"),
        }
    }
}
impl ::std::str::FromStr for OrderSettledStatus {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "settled" => Ok(Self::Settled),
            _ => Err("invalid value".into()),
        }
    }
}
#[doc = "Price of an order in whole sats."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(transparent)]
pub struct PriceSat(pub ::std::num::NonZeroU64);
impl ::std::ops::Deref for PriceSat {
    type Target = ::std::num::NonZeroU64;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl ::std::convert::From<PriceSat> for ::std::num::NonZeroU64 {
    fn from(value: PriceSat) -> Self {
        value.0
    }
}
impl ::std::convert::From<::std::num::NonZeroU64> for PriceSat {
    fn from(value: ::std::num::NonZeroU64) -> Self {
        Self(value)
    }
}
impl ::std::fmt::Display for PriceSat {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        self.0.fmt(f)
    }
}
impl ::std::str::FromStr for PriceSat {
    type Err = <::std::num::NonZeroU64 as ::std::str::FromStr>::Err;
    fn from_str(value: &str) -> ::std::result::Result<Self, Self::Err> {
        Ok(Self(value.parse()?))
    }
}
#[doc = "A non-negative amount in whole sats, bounded by the 21M BTC supply so it fits i64 and a JavaScript safe integer."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Default,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(transparent)]
pub struct Sat(pub i64);
impl ::std::ops::Deref for Sat {
    type Target = i64;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl ::std::convert::From<Sat> for i64 {
    fn from(value: Sat) -> Self {
        value.0
    }
}
impl ::std::convert::From<i64> for Sat {
    fn from(value: i64) -> Self {
        Self(value)
    }
}
impl ::std::fmt::Display for Sat {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        self.0.fmt(f)
    }
}
impl ::std::str::FromStr for Sat {
    type Err = <i64 as ::std::str::FromStr>::Err;
    fn from_str(value: &str) -> ::std::result::Result<Self, Self::Err> {
        Ok(Self(value.parse()?))
    }
}
#[doc = "Why a settle attempt failed. In every case the payer's token was not spent by the wallet."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
pub enum SettleFailureCode {
    #[serde(rename = "wrong_mint")]
    WrongMint,
    #[serde(rename = "wrong_unit")]
    WrongUnit,
    #[serde(rename = "underpaid")]
    Underpaid,
    #[serde(rename = "already_spent")]
    AlreadySpent,
    #[serde(rename = "invalid_token")]
    InvalidToken,
    #[serde(rename = "mint_unavailable")]
    MintUnavailable,
}
impl ::std::convert::TryFrom<&str> for SettleFailureCode {
    type Error = self::error::ConversionError;
    fn try_from(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::convert::TryFrom<::std::string::String> for SettleFailureCode {
    type Error = self::error::ConversionError;
    fn try_from(
        value: ::std::string::String,
    ) -> ::std::result::Result<Self, self::error::ConversionError> {
        value.parse()
    }
}
impl ::std::fmt::Display for SettleFailureCode {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        match *self {
            Self::WrongMint => f.write_str("wrong_mint"),
            Self::WrongUnit => f.write_str("wrong_unit"),
            Self::Underpaid => f.write_str("underpaid"),
            Self::AlreadySpent => f.write_str("already_spent"),
            Self::InvalidToken => f.write_str("invalid_token"),
            Self::MintUnavailable => f.write_str("mint_unavailable"),
        }
    }
}
impl ::std::str::FromStr for SettleFailureCode {
    type Err = self::error::ConversionError;
    fn from_str(value: &str) -> ::std::result::Result<Self, self::error::ConversionError> {
        match value {
            "wrong_mint" => Ok(Self::WrongMint),
            "wrong_unit" => Ok(Self::WrongUnit),
            "underpaid" => Ok(Self::Underpaid),
            "already_spent" => Ok(Self::AlreadySpent),
            "invalid_token" => Ok(Self::InvalidToken),
            "mint_unavailable" => Ok(Self::MintUnavailable),
            _ => Err("invalid value".into()),
        }
    }
}
#[doc = "POST /v1/settle. Receive `token` for order `order_id` and keep exactly `price_sat`; the rest becomes claimable change."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(deny_unknown_fields)]
pub struct SettleRequest {
    pub order_id: OrderId,
    pub price_sat: PriceSat,
    pub token: CashuToken,
}
#[doc = "Seconds since the Unix epoch, UTC."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Default,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(transparent)]
pub struct UnixSeconds(pub i64);
impl ::std::ops::Deref for UnixSeconds {
    type Target = i64;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl ::std::convert::From<UnixSeconds> for i64 {
    fn from(value: UnixSeconds) -> Self {
        value.0
    }
}
impl ::std::convert::From<i64> for UnixSeconds {
    fn from(value: i64) -> Self {
        Self(value)
    }
}
impl ::std::fmt::Display for UnixSeconds {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        self.0.fmt(f)
    }
}
impl ::std::str::FromStr for UnixSeconds {
    type Err = <i64 as ::std::str::FromStr>::Err;
    fn from_str(value: &str) -> ::std::result::Result<Self, Self::Err> {
        Ok(Self(value.parse()?))
    }
}
#[doc = "GET /v1/balance: what the merchant holds, from the wallet's own proof store and order ledger."]
#[derive(
    :: serde :: Deserialize,
    :: serde :: Serialize,
    Clone,
    Copy,
    Debug,
    Eq,
    Hash,
    Ord,
    PartialEq,
    PartialOrd,
)]
#[serde(deny_unknown_fields)]
pub struct WalletBalance {
    pub merchant_sat: Sat,
    #[doc = "Unclaimed change the merchant holds for payers, not counted in merchant_sat."]
    pub owed_sat: Sat,
}
#[doc = "Private Worker to wallet interface, version 1. Server to server only; nothing here is sent to a browser. Every request carries `Authorization: Bearer <shared secret>`. Routes: `POST /v1/settle` (SettleRequest -> OrderResult), `GET /v1/orders/{order_id}` (-> OrderResult), `GET /v1/orders/{order_id}/change` (-> ChangeClaim), `GET /v1/balance` (-> WalletBalance). Any other non-2xx response body is an ErrorResponse. Every object rejects unknown properties. A property is optional only where the schema leaves it out of `required`; an optional property is never null. A nullable property is always present."]
#[derive(
    :: serde :: Deserialize, :: serde :: Serialize, Clone, Debug, Default, Eq, Hash, PartialEq,
)]
#[serde(transparent)]
pub struct WalletContractV1(pub ::serde_json::Value);
impl ::std::ops::Deref for WalletContractV1 {
    type Target = ::serde_json::Value;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl ::std::convert::From<WalletContractV1> for ::serde_json::Value {
    fn from(value: WalletContractV1) -> Self {
        value.0
    }
}
impl ::std::convert::From<::serde_json::Value> for WalletContractV1 {
    fn from(value: ::serde_json::Value) -> Self {
        Self(value)
    }
}
impl ::std::fmt::Display for WalletContractV1 {
    fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> ::std::fmt::Result {
        self.0.fmt(f)
    }
}
impl ::std::str::FromStr for WalletContractV1 {
    type Err = <::serde_json::Value as ::std::str::FromStr>::Err;
    fn from_str(value: &str) -> ::std::result::Result<Self, Self::Err> {
        Ok(Self(value.parse()?))
    }
}
#[doc = " Error types."]
pub mod error {
    #[doc = r" Error from a `TryFrom` or `FromStr` implementation."]
    pub struct ConversionError(::std::borrow::Cow<'static, str>);
    impl ::std::error::Error for ConversionError {}
    impl ::std::fmt::Display for ConversionError {
        fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> Result<(), ::std::fmt::Error> {
            ::std::fmt::Display::fmt(&self.0, f)
        }
    }
    impl ::std::fmt::Debug for ConversionError {
        fn fmt(&self, f: &mut ::std::fmt::Formatter<'_>) -> Result<(), ::std::fmt::Error> {
            ::std::fmt::Debug::fmt(&self.0, f)
        }
    }
    impl From<&'static str> for ConversionError {
        fn from(value: &'static str) -> Self {
            Self(value.into())
        }
    }
    impl From<String> for ConversionError {
        fn from(value: String) -> Self {
            Self(value.into())
        }
    }
}
