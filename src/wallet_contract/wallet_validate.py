"""Runtime validation for the wallet contract, standard library only.

The generated TypedDicts in wallet_types.py describe the shapes but check
nothing at runtime, so every payload that crosses the Worker/wallet boundary
goes through validate() first. Only the JSON Schema keywords the contract
uses are implemented; any other keyword fails at import, so a schema edit
cannot silently weaken validation.
"""

import re
from typing import Any, cast

from .wallet_schema import SCHEMA

DEFS = cast(dict[str, Any], SCHEMA["$defs"])
KEYWORDS = {
    "$ref", "description", "type", "const", "enum", "pattern", "minLength",
    "maxLength", "minimum", "maximum", "required", "properties",
    "additionalProperties", "oneOf", "anyOf",
}  # fmt: skip
TYPES = {"string": str, "integer": int, "object": dict, "null": type(None)}


class ContractError(ValueError):
    """A payload does not match the contract. `path` locates the bad value."""

    def __init__(self, path: str, reason: str) -> None:
        super().__init__(f"{path}: {reason}")
        self.path = path


def validate(name: str, value: Any) -> Any:
    """Return `value` unchanged if it is a valid `name`, else raise ContractError."""
    _check(DEFS[name], value, "$")
    return value


def _check(s: dict[str, Any], v: Any, path: str) -> None:
    if "$ref" in s:
        _check(_resolve(s), v, path)
    if "type" in s and not _is_type(v, s["type"]):
        raise ContractError(path, f"expected {s['type']}")
    if "const" in s and v != s["const"]:
        raise ContractError(path, f"expected {s['const']!r}")
    if "enum" in s and v not in s["enum"]:
        raise ContractError(path, f"expected one of {', '.join(s['enum'])}")
    if "minLength" in s and len(v) < s["minLength"]:
        raise ContractError(path, f"shorter than {s['minLength']}")
    if "maxLength" in s and len(v) > s["maxLength"]:
        raise ContractError(path, f"longer than {s['maxLength']}")
    # Patterns are written ^...$; fullmatch on the body avoids Python's `$`
    # also matching before a trailing newline.
    if "pattern" in s and not re.fullmatch(s["pattern"][1:-1], v):
        raise ContractError(path, f"does not match {s['pattern']}")
    if "minimum" in s and v < s["minimum"]:
        raise ContractError(path, f"less than {s['minimum']}")
    if "maximum" in s and v > s["maximum"]:
        raise ContractError(path, f"greater than {s['maximum']}")
    if "required" in s:
        missing = [k for k in s["required"] if k not in v]
        if missing:
            raise ContractError(path, f"missing {', '.join(missing)}")
    if s.get("additionalProperties") is False:
        extra = sorted(v.keys() - s.get("properties", {}).keys())
        if extra:
            raise ContractError(path, f"unknown {', '.join(extra)}")
    for key, sub in s.get("properties", {}).items():
        if key in v:
            _check(sub, v[key], f"{path}.{key}")
    if "oneOf" in s or "anyOf" in s:
        _check_union(s, v, path)


def _is_type(v: Any, name: str) -> bool:
    # bool is an int subclass in Python; JSON true is never an integer. A
    # call, not an inline `type(v) is`, so v stays Any for the checks after it.
    return type(v) is TYPES[name]


def _resolve(s: dict[str, Any]) -> dict[str, Any]:
    return DEFS[s["$ref"].removeprefix("#/$defs/")] if "$ref" in s else s


def _tags(s: dict[str, Any]) -> dict[str, Any]:
    """The const properties of an object variant, e.g. {"status": "settled"}."""
    props = _resolve(s).get("properties", {})
    return {k: p["const"] for k, p in props.items() if "const" in p}


def _check_union(s: dict[str, Any], v: Any, path: str) -> None:
    branches = s.get("oneOf") or s["anyOf"]
    if isinstance(v, dict) and all(_tags(b) for b in branches):
        # A tagged union: report a bad tag, or only the errors of the variant
        # the tag names, instead of one error per variant.
        picked = [b for b in branches if _tags(b).items() <= v.items()]
        if not picked:
            key = next(iter(_tags(branches[0])))
            allowed = ", ".join(str(_tags(b).get(key)) for b in branches)
            raise ContractError(f"{path}.{key}", f"expected one of {allowed}")
        if len(picked) == 1:
            return _check(picked[0], v, path)
        branches = picked
    errors: list[str] = []
    for branch in branches:
        try:
            _check(branch, v, path)
        except ContractError as e:
            errors.append(str(e))
    matched = len(branches) - len(errors)
    if matched == 0:
        raise ContractError(path, "matches no variant (" + "; ".join(errors) + ")")
    if "oneOf" in s and matched > 1:
        raise ContractError(path, "matches more than one variant")


# Keywords that only make sense for one JSON type. _check relies on "type"
# being checked first, so each of these must sit beside its type.
NEEDS_TYPE = {
    "minLength": "string", "maxLength": "string", "pattern": "string",
    "const": "string", "enum": "string", "minimum": "integer", "maximum": "integer",
    "required": "object", "properties": "object", "additionalProperties": "object",
}  # fmt: skip


def _audit(node: dict[str, Any]) -> None:
    if unknown := node.keys() - KEYWORDS:
        raise NotImplementedError(f"unsupported schema keywords: {sorted(unknown)}")
    for key in node.keys() & NEEDS_TYPE.keys():
        if node.get("type") != NEEDS_TYPE[key]:
            raise NotImplementedError(f"{key} needs type {NEEDS_TYPE[key]}")
    if node.get("additionalProperties", False) is not False:
        raise NotImplementedError("additionalProperties must be false")
    pattern = node.get("pattern", "^$")
    if not (pattern.startswith("^") and pattern.endswith("$")):
        raise NotImplementedError(f"pattern must be anchored: {pattern}")
    for sub in [*node.get("properties", {}).values(), *node.get("oneOf", []),
                *node.get("anyOf", [])]:  # fmt: skip
        _audit(sub)


for _definition in DEFS.values():
    _audit(_definition)
