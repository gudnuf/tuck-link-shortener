"""Runs the shared fixtures through the Python side of the wallet contract.

Each fixture is named <Definition>.<case>.json. Valid ones must pass and
survive a JSON round trip unchanged; invalid ones must raise ContractError.
"""

import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "generated" / "python")]

from wallet_validate import ContractError, validate  # noqa: E402

FIXTURES = HERE.parent / "fixtures"


def fixtures(kind: str) -> list[tuple[str, str, object]]:
    paths = sorted((FIXTURES / kind).glob("*.json"))
    assert paths, f"no {kind} fixtures"
    return [(p.name, p.name.split(".")[0], json.loads(p.read_text())) for p in paths]


class Fixtures(unittest.TestCase):
    def test_valid_fixtures_pass_and_round_trip(self) -> None:
        for name, definition, value in fixtures("valid"):
            with self.subTest(name):
                validate(definition, value)
                again = json.loads(json.dumps(validate(definition, value)))
                self.assertEqual(again, value)
                validate(definition, again)

    def test_invalid_fixtures_fail_clearly(self) -> None:
        for name, definition, value in fixtures("invalid"):
            with self.subTest(name):
                with self.assertRaises(ContractError) as caught:
                    validate(definition, value)
                self.assertTrue(str(caught.exception).startswith("$"))
                print(f"  rejected {name}: {caught.exception}")

    def test_bool_is_not_an_integer(self) -> None:
        # Literal check on the Python-specific trap: True == 1.
        expected = r"^\$\.price_sat: expected integer$"
        with self.assertRaisesRegex(ContractError, expected):
            validate(
                "SettleRequest",
                {"order_id": "ord_" + "0" * 26, "token": "cashuBx", "price_sat": True},
            )

    def test_generated_types_import_with_stdlib_only(self) -> None:
        import wallet_types

        self.assertEqual(
            wallet_types.SettleRequest.__required_keys__,
            frozenset({"order_id", "token", "price_sat"}),
        )
        self.assertEqual(
            wallet_types.OrderFailed.__optional_keys__, frozenset({"retry_after_s"})
        )

    def test_errors_never_echo_the_token(self) -> None:
        token = "cashuBsecretbearervalue"
        with self.assertRaises(ContractError) as caught:
            validate("ChangeClaim", {"order_id": "x", "token": token})
        self.assertNotIn(token, str(caught.exception))


if __name__ == "__main__":
    unittest.main()
