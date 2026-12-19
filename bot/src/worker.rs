use reqwest::{redirect::Policy, StatusCode};
use url::Url;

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
