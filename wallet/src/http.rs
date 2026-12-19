//! The private Worker-to-wallet routes (contract/wallet.v1.schema.json).

use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use serde::Serialize;
use subtle::ConstantTimeEq;
use wallet_contract::{
    ContractError, ErrorCode, ErrorResponse, Message, OrderId, Sat, SettleRequest, WalletBalance,
};

use crate::redact::Redacted;
use crate::service::{Service, ServiceError, SettleInput};

/// A settle body is one token plus two short fields; the schema caps the
/// token at 16384 characters.
const BODY_LIMIT: usize = 32 * 1024;

pub fn router(service: Arc<Service>, secret: Redacted) -> Router {
    Router::new()
        .route("/v1/settle", post(settle))
        .route("/v1/orders/{id}", get(order))
        .route("/v1/orders/{id}/change", get(change))
        .route("/v1/balance", get(balance))
        .fallback(|| async {
            error(
                StatusCode::NOT_FOUND,
                ErrorCode::InvalidRequest,
                "no such route",
            )
        })
        .with_state(service)
        // Outermost, so the fallback is behind auth too.
        .layer(middleware::from_fn_with_state(Arc::new(secret), auth))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

async fn auth(State(secret): State<Arc<Redacted>>, req: Request, next: Next) -> Response {
    let expected = format!("Bearer {}", secret.expose());
    let got = req
        .headers()
        .get(header::AUTHORIZATION)
        .map(|v| v.as_bytes())
        .unwrap_or_default();
    if bool::from(got.ct_eq(expected.as_bytes())) {
        next.run(req).await
    } else {
        error(
            StatusCode::UNAUTHORIZED,
            ErrorCode::Unauthorized,
            "missing or wrong bearer secret",
        )
    }
}

fn error(status: StatusCode, code: ErrorCode, message: &str) -> Response {
    let message: String = message.chars().take(500).collect();
    let body = ErrorResponse {
        code,
        message: Message::try_from(message.as_str())
            .unwrap_or_else(|_| Message::try_from("error").expect("valid message")),
    };
    json(status, "ErrorResponse", &body)
}

/// Serializes `body` and checks it against the contract before it leaves.
fn json(status: StatusCode, name: &str, body: &impl Serialize) -> Response {
    let value = match serde_json::to_value(body) {
        Ok(v) => v,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    if let Err(e) = wallet_contract::check(name, &value) {
        tracing::error!(definition = name, error = %e, "response breaks the contract");
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    (
        status,
        [(header::CONTENT_TYPE, "application/json")],
        value.to_string(),
    )
        .into_response()
}

fn service_error(e: ServiceError) -> Response {
    match e {
        ServiceError::UnknownOrder => error(
            StatusCode::NOT_FOUND,
            ErrorCode::UnknownOrder,
            "no such order",
        ),
        ServiceError::Conflict(why) => error(StatusCode::CONFLICT, ErrorCode::OrderConflict, why),
        ServiceError::Internal(why) => {
            tracing::error!(error = %why, "internal error");
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                ErrorCode::Internal,
                "internal error",
            )
        }
        ServiceError::Crashed(_) => error(
            StatusCode::INTERNAL_SERVER_ERROR,
            ErrorCode::Internal,
            "crashed",
        ),
    }
}

fn invalid(e: &ContractError) -> Response {
    // Schema messages carry JSON pointers, never values; serde type errors
    // may quote a value, so they get a fixed message.
    let message = match e {
        ContractError::Schema(_) | ContractError::Json(_) => e.to_string(),
        ContractError::Type(_) => "request does not fit the contract types".into(),
    };
    error(StatusCode::BAD_REQUEST, ErrorCode::InvalidRequest, &message)
}

fn order_id(id: &str) -> Result<OrderId, Response> {
    OrderId::try_from(id).map_err(|_| {
        error(
            StatusCode::BAD_REQUEST,
            ErrorCode::InvalidRequest,
            "order_id does not match ^ord_[0-9a-z]{26}$",
        )
    })
}

async fn settle(State(service): State<Arc<Service>>, body: Bytes) -> Response {
    let Ok(text) = std::str::from_utf8(&body) else {
        return error(
            StatusCode::BAD_REQUEST,
            ErrorCode::InvalidRequest,
            "body is not UTF-8",
        );
    };
    let req: SettleRequest = match wallet_contract::parse("SettleRequest", text) {
        Ok(r) => r,
        Err(e) => return invalid(&e),
    };
    let input = SettleInput {
        order_id: req.order_id.to_string(),
        token: Redacted::new(String::from(req.token)),
        price_sat: req.price_sat.0.get(),
    };
    // Spawned so a dropped connection cannot cancel a swap halfway.
    let task = tokio::spawn(async move { service.settle(&input).await });
    match task.await {
        Ok(Ok(result)) => json(StatusCode::OK, "OrderResult", &result),
        Ok(Err(e)) => service_error(e),
        Err(_) => error(
            StatusCode::INTERNAL_SERVER_ERROR,
            ErrorCode::Internal,
            "settle task failed",
        ),
    }
}

async fn order(State(service): State<Arc<Service>>, Path(id): Path<String>) -> Response {
    let id = match order_id(&id) {
        Ok(id) => id,
        Err(r) => return r,
    };
    let task = tokio::spawn(async move { service.order(&id).await });
    match task.await {
        Ok(Ok(result)) => json(StatusCode::OK, "OrderResult", &result),
        Ok(Err(e)) => service_error(e),
        Err(_) => error(
            StatusCode::INTERNAL_SERVER_ERROR,
            ErrorCode::Internal,
            "order task failed",
        ),
    }
}

async fn change(State(service): State<Arc<Service>>, Path(id): Path<String>) -> Response {
    let id = match order_id(&id) {
        Ok(id) => id,
        Err(r) => return r,
    };
    match service.change(&id).await {
        Ok(claim) => json(StatusCode::OK, "ChangeClaim", &claim),
        Err(e) => service_error(e),
    }
}

/// Lets tests and operators read the merchant's funds from the wallet itself.
async fn balance(State(service): State<Arc<Service>>) -> Response {
    match service.balance().await {
        Ok(b) => json(
            StatusCode::OK,
            "WalletBalance",
            &WalletBalance {
                merchant_sat: Sat(b.merchant_sat as i64),
                owed_sat: Sat(b.owed_sat as i64),
            },
        ),
        Err(e) => service_error(e),
    }
}
