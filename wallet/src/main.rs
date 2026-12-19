//! Local wallet service. P0 only answers a health check; P1 adds the
//! authenticated order routes.

use axum::{routing::get, Router};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    // Loopback only: the wallet has no public endpoint (PLAN.md §9).
    let addr = std::env::var("TUCK_WALLET_ADDR").unwrap_or_else(|_| "127.0.0.1:8790".into());
    let app = Router::new().route("/healthz", get(|| async { "ok" }));
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    axum::serve(listener, app).await
}
