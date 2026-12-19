use reqwest::{redirect::Policy, StatusCode};
use url::Url;

use crate::checkout::{Checkout, OrderRequest};
use crate::BoxError;

/// Creates free links through the Worker's form endpoint, the same request a
/// browser without JavaScript sends.
pub struct Worker {
    http: reqwest::Client,
    origin: String,
}

impl Worker {
    pub fn new(origin: &Url) -> Result<Self, BoxError> {
        Ok(Self {
            // The code is read from the 303 Location, so redirects stay unfollowed.
            http: reqwest::Client::builder()
                .redirect(Policy::none())
                .build()?,
            origin: origin.origin().ascii_serialization(),
        })
    }

    pub fn short_url(&self, code: &str) -> String {
        format!("{}/{code}", self.origin)
    }

    /// Returns the new code. The Worker answers a cross-site POST with 403,
    /// so the Origin header names the Worker itself.
    pub async fn create_link(&self, url: &str) -> Result<String, String> {
        let res = self
            .http
            .post(format!("{}/links", self.origin))
            .header("origin", &self.origin)
            .form(&[("url", url), ("alias", "")])
            .send()
            .await
            .map_err(|e| format!("Worker unreachable: {e}"))?;
        if res.status() != StatusCode::SEE_OTHER {
            return Err(format!("Worker answered {}", res.status().as_u16()));
        }
        let location = res
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .ok_or("303 without Location")?;
        let base = Url::parse(&self.origin).map_err(|e| e.to_string())?;
        let target = base.join(location).map_err(|e| e.to_string())?;
        target
            .query_pairs()
            .find(|(k, _)| k == "created")
            .map(|(_, v)| v.into_owned())
            .ok_or_else(|| format!("unexpected Location {location}"))
    }
}

/// Creates paid-alias orders through the same form endpoint. The bot speaks
/// for the Nostr user: the Worker takes the `requester` field only with the
/// bot's bearer secret (its `BOT_SECRET`), so each npub gets its own limits.
/// No `Debug`: it holds the secret.
pub struct WorkerCheckout {
    http: reqwest::Client,
    origin: String,
    secret: String,
}

impl WorkerCheckout {
    pub fn new(origin: &Url, secret: String) -> Result<Self, BoxError> {
        Ok(Self {
            http: reqwest::Client::builder()
                .redirect(Policy::none())
                .build()?,
            origin: origin.origin().ascii_serialization(),
            secret,
        })
    }
}

impl Checkout for WorkerCheckout {
    /// Returns the absolute checkout URL from the 303 Location. Error texts
    /// are logged, so none of them quotes the Location.
    async fn create_order(&self, order: &OrderRequest) -> Result<String, String> {
        let requester = format!("npub:{}", order.requester.to_hex());
        let res = self
            .http
            .post(format!("{}/links", self.origin))
            .header("origin", &self.origin)
            .header("authorization", format!("Bearer {}", self.secret))
            .form(&[
                ("url", order.url.as_str()),
                ("alias", order.alias.as_str()),
                ("requester", requester.as_str()),
            ])
            .send()
            .await
            .map_err(|e| format!("Worker unreachable: {e}"))?;
        match res.status() {
            StatusCode::SEE_OTHER => {}
            StatusCode::CONFLICT => return Err("alias taken".into()),
            StatusCode::TOO_MANY_REQUESTS => return Err("requester has an open order".into()),
            other => return Err(format!("Worker answered {}", other.as_u16())),
        }
        let location = res
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .ok_or("303 without Location")?;
        // Any other target means paid mode is off and the alias was made free.
        if !location.starts_with("/checkout/") {
            return Err("the Worker is not in paid mode".into());
        }
        Ok(format!("{}{location}", self.origin))
    }
}
