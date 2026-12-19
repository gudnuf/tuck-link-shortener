//! Runs the shared fixtures in contract/fixtures through the Rust side.
//! Each file is named `<Definition>.<case>.json`. Valid ones must parse into
//! the generated type and serialize back to the same JSON; invalid ones must
//! be rejected.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use wallet_contract::{
    ChangeClaim, ContractError, ErrorResponse, OrderFailed, OrderResult, SettleRequest,
    WalletBalance, parse,
};

fn fixtures(kind: &str) -> Vec<(String, String, String)> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../fixtures")
        .join(kind);
    let mut paths: Vec<PathBuf> = fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .map(|entry| entry.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    paths.sort();
    assert!(!paths.is_empty(), "no {kind} fixtures");
    paths
        .into_iter()
        .map(|p| {
            let file = p.file_name().unwrap().to_string_lossy().into_owned();
            let definition = file.split('.').next().unwrap().to_owned();
            (file, definition, fs::read_to_string(&p).unwrap())
        })
        .collect()
}

/// Parses as `T`, serializes back and returns the re-serialized JSON.
fn round_trip<T: DeserializeOwned + Serialize>(
    name: &str,
    json: &str,
) -> Result<Value, ContractError> {
    let typed: T = parse(name, json)?;
    Ok(serde_json::to_value(&typed).expect("generated types serialize"))
}

fn parse_as(definition: &str, json: &str) -> Result<Value, ContractError> {
    match definition {
        "SettleRequest" => round_trip::<SettleRequest>(definition, json),
        "OrderResult" => round_trip::<OrderResult>(definition, json),
        "ChangeClaim" => round_trip::<ChangeClaim>(definition, json),
        "ErrorResponse" => round_trip::<ErrorResponse>(definition, json),
        "WalletBalance" => round_trip::<WalletBalance>(definition, json),
        other => panic!("no Rust type mapped for fixture definition {other}"),
    }
}

#[test]
fn valid_fixtures_parse_and_round_trip() {
    for (file, definition, json) in fixtures("valid") {
        let original: Value = serde_json::from_str(&json).unwrap();
        let again = parse_as(&definition, &json).unwrap_or_else(|e| panic!("{file}: {e}"));
        assert_eq!(again, original, "{file}: round trip changed the JSON");
    }
}

#[test]
fn invalid_fixtures_are_rejected() {
    for (file, definition, json) in fixtures("invalid") {
        match parse_as(&definition, &json) {
            Ok(v) => panic!("{file}: accepted as {v}"),
            Err(ContractError::Schema(errors)) => {
                println!("  rejected {file}: {}", errors.join("; "))
            }
            Err(e) => panic!("{file}: rejected for the wrong reason: {e}"),
        }
    }
}

#[test]
fn null_optional_and_missing_nullable_differ() {
    // Literal cases for the optional-vs-nullable rule, checked on the bare
    // serde types so they hold even without the schema pass in `parse`.
    let failed = r#"{"status":"failed","order_id":"ord_00000000000000000000000000","code":"mint_unavailable","message":"Mint down.","retry_after_s":null}"#;
    assert!(serde_json::from_str::<OrderFailed>(failed).is_err());

    let claim = r#"{"order_id":"ord_00000000000000000000000000","state":"none","change_sat":0,"expires_at":null}"#;
    assert!(serde_json::from_str::<ChangeClaim>(claim).is_err());
}

#[test]
fn optional_field_is_omitted_and_nullable_field_is_null_on_output() {
    let failed: OrderResult = parse(
        "OrderResult",
        r#"{"status":"failed","order_id":"ord_00000000000000000000000000","code":"underpaid","message":"Short."}"#,
    )
    .unwrap();
    assert!(
        !serde_json::to_string(&failed)
            .unwrap()
            .contains("retry_after_s")
    );

    let claim: ChangeClaim = parse(
        "ChangeClaim",
        r#"{"order_id":"ord_00000000000000000000000000","state":"none","change_sat":0,"token":null,"expires_at":null}"#,
    )
    .unwrap();
    assert!(
        serde_json::to_string(&claim)
            .unwrap()
            .contains(r#""token":null"#)
    );
}

#[test]
fn errors_never_echo_the_token() {
    let token = "cashuBsecretbearervalue";
    let json = format!(r#"{{"order_id":"x","token":"{token}","price_sat":0,"extra":1}}"#);
    let error = parse::<SettleRequest>("SettleRequest", &json)
        .unwrap_err()
        .to_string();
    assert!(!error.contains(token), "{error}");
}
