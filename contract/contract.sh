#!/usr/bin/env bash
# Wallet contract tooling for contract/wallet.v1.schema.json.
#   contract/contract.sh gen    rewrite contract/generated/ and src/wallet_contract/
#   contract/contract.sh check  generate into a temp dir; fail if either differs
#   contract/contract.sh test   run the shared fixtures in Python and Rust
# Generators are pinned and dev-only: datamodel-code-generator through
# uv.lock, cargo-typify through `cargo install --locked` into .tools/.
set -euo pipefail

TYPIFY_VERSION=0.11.0
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

# Rust comes from the flake's locked nixpkgs when it is not on PATH, so the
# toolchain is pinned without editing flake.nix.
if ! command -v cargo >/dev/null 2>&1; then
  command -v nix >/dev/null 2>&1 || { echo "contract: need cargo or nix" >&2; exit 1; }
  exec nix --option warn-dirty false shell --inputs-from . nixpkgs#cargo nixpkgs#rustc -c "$0" "$@"
fi

# A no-op when this exact version is already installed.
cargo install --quiet --locked --version "$TYPIFY_VERSION" --root .tools/cargo cargo-typify

generate() {
  local out=$1
  mkdir -p "$out/python" "$out/rust"
  uv run --locked --quiet datamodel-codegen \
    --input contract/wallet.v1.schema.json --input-file-type jsonschema \
    --output-model-type typing.TypedDict --no-use-closed-typed-dict \
    --target-python-version 3.12 --enum-field-as-literal all \
    --use-schema-description --use-union-operator --use-exact-imports \
    --formatters builtin --disable-timestamp --disable-future-imports \
    --output "$out/python/wallet_types.py"
  uv run --locked --quiet python contract/python/embed_schema.py \
    contract/wallet.v1.schema.json > "$out/python/wallet_schema.py"
  .tools/cargo/bin/cargo-typify typify --no-builder \
    contract/wallet.v1.schema.json --output "$out/rust/wallet_contract.rs"
}

# The Worker imports the contract as the package src/wallet_contract, so the
# validator's top-level import of wallet_schema becomes a relative one.
vendor() {
  local from=$1 out=$2
  mkdir -p "$out"
  cp "$from/python/wallet_types.py" "$from/python/wallet_schema.py" "$out/"
  sed 's/^from wallet_schema import /from .wallet_schema import /' \
    contract/python/wallet_validate.py > "$out/wallet_validate.py"
  echo '"""Wallet contract v1, copied by contract/contract.sh. Do not edit."""' \
    > "$out/__init__.py"
}

case "${1:-}" in
  gen)
    generate contract/generated
    vendor contract/generated src/wallet_contract
    echo "contract: regenerated contract/generated and src/wallet_contract"
    ;;
  check)
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    generate "$tmp/generated"
    vendor "$tmp/generated" "$tmp/wallet_contract"
    if ! diff -ru -x __pycache__ contract/generated "$tmp/generated" >&2 ||
       ! diff -ru -x __pycache__ src/wallet_contract "$tmp/wallet_contract" >&2; then
      echo "contract: generated files are stale; run npm run contract:gen" >&2
      exit 1
    fi
    echo "contract: generated files match the schema"
    ;;
  test)
    PYTHONDONTWRITEBYTECODE=1 uv run --locked python contract/python/test_contract.py
    cargo test --quiet --locked --manifest-path contract/rust/Cargo.toml
    ;;
  *)
    echo "usage: contract/contract.sh gen|check|test" >&2
    exit 2
    ;;
esac
