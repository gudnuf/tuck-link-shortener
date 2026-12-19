"""Order state machine (PLAN.md §9) against migrations 0001-0002 in sqlite.

Run: npm run test:orders. Expected values are literals.
"""

import asyncio
import sqlite3
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parents[1] / "src")]

import harness  # noqa: E402, F401  (stands in for the Worker-only js module)
from fake_d1 import FakeD1  # noqa: E402

import links  # noqa: E402
import orders  # noqa: E402
from links import Rejected  # noqa: E402

T0 = 1_800_000_000
URL = "https://example.com/landing"
TOKEN = "cashuBo2FteBtodHRwczovL3Rlc3RudXQuY2FzaHUuc3BhY2U"


def settled(order_id: str, change: int = 0, price: int = 10) -> dict:
    return {"status": "settled", "order_id": order_id, "price_sat": price,
            "received_sat": 10 + change, "fee_sat": 0, "change_sat": change,
            "settled_at": T0 + 5}  # fmt: skip


def failed(order_id: str, code: str) -> dict:
    return {"status": "failed", "order_id": order_id, "code": code,
            "message": "The token was not spent."}  # fmt: skip


class FakeWallet:
    """Returns scripted answers and records each call. `gate` holds settle()."""

    def __init__(self, settle=None, order=None) -> None:
        self.answers = {"settle": settle, "order": order}
        self.calls: list[tuple[str, object]] = []
        self.gate: asyncio.Event | None = None

    async def _answer(self, kind: str, arg: object) -> dict | None:
        self.calls.append((kind, arg))
        if kind == "settle" and self.gate is not None:
            await self.gate.wait()
        answer = self.answers[kind]
        return answer(arg) if callable(answer) else answer

    async def settle(self, request: dict) -> dict | None:
        return await self._answer("settle", request)

    async def order(self, order_id: str) -> dict | None:
        return await self._answer("order", order_id)


class Base(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        # Subtests call setUp again for a fresh database.
        if getattr(self, "db", None):
            self.db.conn.close()
        self.db = FakeD1()

    def tearDown(self) -> None:
        self.db.conn.close()

    async def reserve(self, alias="paid-one", requester="cookie-a", now=T0,
                      source=None):  # fmt: skip
        return await orders.reserve(self.db, alias, URL, requester, now, source)

    def order(self, order_id: str) -> dict:
        return self.db.rows("SELECT * FROM orders WHERE id = ?", order_id)[0]

    def state(self, order_id: str) -> str:
        return self.order(order_id)["state"]

    def link(self, code: str) -> dict | None:
        rows = self.db.rows("SELECT * FROM links WHERE code = ?", code)
        return rows[0] if rows else None

    def force(self, order_id: str, state: str) -> None:
        self.db.rows("UPDATE orders SET state = ? WHERE id = ?", state, order_id)


class Ids(unittest.TestCase):
    def test_order_id_is_ord_plus_26_lowercase_base32(self) -> None:
        ids = {orders.new_order_id() for _ in range(50)}
        self.assertEqual(len(ids), 50)
        for order_id in ids:
            self.assertRegex(order_id, r"^ord_[a-z2-7]{26}$")


class Reserve(Base):
    async def test_reserve_holds_the_alias_for_ten_minutes(self) -> None:
        order_id, cap = await self.reserve()
        row = self.order(order_id)
        self.assertEqual(row["state"], "reserved")
        self.assertEqual(row["alias"], "paid-one")
        self.assertEqual(row["created_at"], 1_800_000_000)
        self.assertEqual(row["expires_at"], 1_800_000_600)
        self.assertEqual(row["price_sat"], 10)
        link = self.link("paid-one")
        self.assertEqual((link["status"], link["url"], link["is_alias"]),
                         ("reserved", URL, 1))  # fmt: skip
        self.assertGreaterEqual(len(cap), 43)

    async def test_capability_and_requester_are_stored_only_as_hashes(self) -> None:
        order_id, cap = await self.reserve(requester="cookie-a")
        row = self.order(order_id)
        self.assertNotIn(cap, row.values())
        self.assertNotIn("cookie-a", row.values())
        self.assertRegex(row["cap_hash"], r"^[0-9a-f]{64}$")
        self.assertRegex(row["requester"], r"^[0-9a-f]{64}$")
        found = await orders.by_capability(self.db, cap)
        self.assertEqual(found["id"], order_id)
        self.assertIsNone(await orders.by_capability(self.db, cap + "x"))

    async def test_reserved_alias_returns_404_and_is_not_listed(self) -> None:
        await self.reserve()
        self.assertIsNone(await links.destination(self.db, "paid-one", count=True))
        self.assertIsNone(await links.destination(self.db, "paid-one", count=False))
        self.assertEqual(await links.all_links(self.db), [])
        self.assertEqual(self.link("paid-one")["clicks"], 0)

    async def test_taken_or_reserved_alias_is_409(self) -> None:
        await links.create(self.db, URL, "taken")
        with self.assertRaises(Rejected) as taken:
            await self.reserve(alias="taken")
        self.assertEqual(taken.exception.status, 409)
        await self.reserve(alias="held", requester="a")
        with self.assertRaises(Rejected) as held:
            await self.reserve(alias="held", requester="b")
        self.assertEqual(held.exception.status, 409)
        with self.assertRaises(Rejected) as free_path:
            await links.create(self.db, URL, "held")
        self.assertEqual(free_path.exception.status, 409)
        self.assertEqual(len(self.db.rows("SELECT * FROM orders")), 1)

    async def test_one_open_reservation_per_requester(self) -> None:
        await self.reserve(alias="first", requester="a")
        with self.assertRaises(Rejected) as second:
            await self.reserve(alias="second", requester="a")
        self.assertEqual(second.exception.status, 429)
        self.assertIn("You already have an open checkout", str(second.exception))
        self.assertIsNone(self.link("second"))
        await self.reserve(alias="second", requester="b")

    async def test_bot_requesters_are_keyed_by_pubkey(self) -> None:
        alice, bob = "npub:" + "a" * 64, "npub:" + "b" * 64
        await self.reserve(alias="from-alice", requester=alice)
        with self.assertRaises(Rejected):
            await self.reserve(alias="again-alice", requester=alice)
        await self.reserve(alias="from-bob", requester=bob)

    async def test_paying_and_uncertain_orders_count_as_open(self) -> None:
        order_id, _ = await self.reserve(alias="first", requester="a")
        for state in ("paying", "uncertain"):
            self.force(order_id, state)
            with self.assertRaises(Rejected):
                await self.reserve(alias="second", requester="a", now=T0 + 900)
        self.force(order_id, "active")
        await self.reserve(alias="second", requester="a", now=T0 + 900)

    async def test_five_reservations_per_requester_per_hour(self) -> None:
        for i in range(5):  # each expires before the next one starts
            await self.reserve(alias=f"alias-{i}", requester="a", now=T0 + i * 601)
        with self.assertRaises(Rejected) as limited:
            await self.reserve(alias="alias-5", requester="a", now=T0 + 3004)
        self.assertEqual(limited.exception.status, 429)
        await self.reserve(alias="alias-5", requester="a", now=T0 + 3601)

    async def test_rate_limit_follows_the_source_across_new_requesters(self) -> None:
        # A web client that clears its cookie is a new requester, same IP.
        for i in range(5):
            await self.reserve(alias=f"alias-{i}", requester=f"cookie-{i}",
                               source="203.0.113.7", now=T0 + i)  # fmt: skip
        with self.assertRaises(Rejected) as limited:
            await self.reserve(alias="alias-5", requester="cookie-5",
                               source="203.0.113.7", now=T0 + 5)  # fmt: skip
        self.assertEqual(limited.exception.status, 429)
        self.assertIn("Too many checkouts", str(limited.exception))
        await self.reserve(alias="alias-5", requester="cookie-5",
                           source="203.0.113.8", now=T0 + 5)  # fmt: skip

    async def test_open_reservation_follows_the_requester_not_the_source(self) -> None:
        await self.reserve(alias="first", requester="cookie-a", source="198.51.100.1")
        with self.assertRaises(Rejected):
            await self.reserve(alias="second", requester="cookie-a",
                               source="198.51.100.2")  # fmt: skip
        await self.reserve(alias="second", requester="cookie-b", source="198.51.100.1")

    async def test_source_is_stored_only_as_a_hash(self) -> None:
        order_id, _ = await self.reserve(source="203.0.113.9")
        row = self.order(order_id)
        self.assertNotIn("203.0.113.9", row.values())
        self.assertRegex(row["source"], r"^[0-9a-f]{64}$")

    async def test_concurrent_reserves_of_one_alias_hold_it_once(self) -> None:
        results = await asyncio.gather(
            *(self.reserve(alias="race", requester=f"r{i}") for i in range(5)),
            return_exceptions=True,
        )
        won = [r for r in results if not isinstance(r, Exception)]
        lost = [r for r in results if isinstance(r, Rejected)]
        self.assertEqual((len(won), len(lost)), (1, 4))
        self.assertEqual(len(self.db.rows("SELECT * FROM links")), 1)
        self.assertEqual(len(self.db.rows("SELECT * FROM orders")), 1)


class Expiry(Base):
    async def test_reserved_expires_at_ttl_and_frees_the_alias(self) -> None:
        order_id, _ = await self.reserve()
        await orders.sweep(self.db, T0 + 599)
        self.assertEqual(self.state(order_id), "reserved")
        await orders.sweep(self.db, T0 + 600)
        self.assertEqual(self.state(order_id), "expired")
        self.assertIsNone(self.link("paid-one"))
        again, _ = await self.reserve(requester="other", now=T0 + 601)
        self.assertEqual(self.state(again), "reserved")

    async def test_expiry_never_touches_in_flight_orders(self) -> None:
        held = {}
        for state in ("paying", "uncertain", "paid"):
            order_id, _ = await self.reserve(alias=f"held-{state}", requester=state)
            self.force(order_id, state)
            held[order_id] = state
        await orders.sweep(self.db, T0 + 10_000)
        for order_id, state in held.items():
            self.assertEqual(self.state(order_id), state)
            self.assertEqual(self.link(f"held-{state}")["status"], "reserved")

    async def test_expired_alias_released_without_freeing_a_newer_hold(self) -> None:
        old, _ = await self.reserve(requester="a")
        await orders.sweep(self.db, T0 + 600)
        new, _ = await self.reserve(requester="b", now=T0 + 601)
        await orders.sweep(self.db, T0 + 602)
        self.assertEqual((self.state(old), self.state(new)), ("expired", "reserved"))
        self.assertEqual(self.link("paid-one")["status"], "reserved")

    async def test_paying_cannot_start_after_ttl(self) -> None:
        order_id, _ = await self.reserve()
        wallet = FakeWallet(settle=settled)
        order = await orders.by_id(self.db, order_id)
        self.assertEqual(await orders.pay(self.db, wallet, order, TOKEN, T0 + 600),
                         "expired")  # fmt: skip
        self.assertEqual(wallet.calls, [])
        self.assertIsNone(self.link("paid-one"))


class Pay(Base):
    async def pay(self, wallet, now=T0 + 1):
        order_id, _ = await self.reserve()
        order = await orders.by_id(self.db, order_id)
        return order_id, await orders.pay(self.db, wallet, order, TOKEN, now)

    async def test_exact_payment_activates_the_alias(self) -> None:
        wallet = FakeWallet(settle=lambda req: settled(req["order_id"]))
        order_id, state = await self.pay(wallet)
        self.assertEqual(state, "active")
        row = self.order(order_id)
        self.assertEqual((row["received_sat"], row["fee_sat"], row["change_sat"],
                          row["settled_at"]), (10, 0, 0, 1_800_000_005))  # fmt: skip
        self.assertEqual(self.link("paid-one")["status"], "active")
        self.assertEqual(wallet.calls, [("settle", {
            "order_id": order_id, "token": TOKEN, "price_sat": 10})])  # fmt: skip
        self.assertEqual(await links.destination(self.db, "paid-one", count=True), URL)
        self.assertEqual(self.link("paid-one")["clicks"], 1)

    async def test_overpayment_records_change(self) -> None:
        wallet = FakeWallet(settle=lambda req: settled(req["order_id"], change=7))
        order_id, state = await self.pay(wallet)
        self.assertEqual(state, "active")
        self.assertEqual(self.order(order_id)["change_sat"], 7)

    async def test_wallet_failures_return_to_reserved(self) -> None:
        for code in ("underpaid", "wrong_mint", "wrong_unit", "already_spent",
                     "invalid_token", "mint_unavailable"):  # fmt: skip
            with self.subTest(code):
                self.setUp()
                wallet = FakeWallet(
                    settle=lambda req, c=code: failed(req["order_id"], c))
                order_id, state = await self.pay(wallet)
                self.assertEqual(state, "reserved")
                self.assertEqual(self.order(order_id)["failure"], code)
                self.assertEqual(self.link("paid-one")["status"], "reserved")

    async def test_unclear_answers_leave_the_order_uncertain(self) -> None:
        cases = {
            "pending": lambda req: {"status": "pending", "order_id": req["order_id"]},
            "no answer": None,
            "other order": lambda req: settled("ord_" + "a" * 26),
            "other price": lambda req: settled(req["order_id"], price=11),
            "error body": {"code": "internal", "message": "boom"},
        }
        for name, answer in cases.items():
            with self.subTest(name):
                self.setUp()
                order_id, state = await self.pay(FakeWallet(settle=answer))
                self.assertEqual(state, "uncertain")
                self.assertIsNone(self.order(order_id)["received_sat"])
                self.assertEqual(self.link("paid-one")["status"], "reserved")

    async def test_malformed_token_is_refused_before_the_wallet(self) -> None:
        order_id, _ = await self.reserve()
        wallet = FakeWallet(settle=settled)
        order = await orders.by_id(self.db, order_id)
        for token in ("", "not-a-token", "cashuC" + "a" * 10, "cashuA" + "a" * 16384):
            with self.assertRaises(Rejected) as refused:
                await orders.pay(self.db, wallet, order, token, T0 + 1)
            self.assertEqual(refused.exception.status, 422)
        self.assertEqual(wallet.calls, [])
        self.assertEqual(self.state(order_id), "reserved")

    async def test_replay_after_success_does_not_call_the_wallet(self) -> None:
        wallet = FakeWallet(settle=lambda req: settled(req["order_id"]))
        order_id, _ = await self.pay(wallet)
        order = await orders.by_id(self.db, order_id)
        again = await orders.pay(self.db, wallet, order, TOKEN, T0 + 2)
        self.assertEqual(again, "active")
        self.assertEqual(len(wallet.calls), 1)

    async def test_simultaneous_payments_settle_once(self) -> None:
        order_id, _ = await self.reserve()
        order = await orders.by_id(self.db, order_id)
        wallet = FakeWallet(settle=lambda req: settled(req["order_id"]))
        wallet.gate = asyncio.Event()
        both = asyncio.gather(
            orders.pay(self.db, wallet, order, TOKEN, T0 + 1),
            orders.pay(self.db, wallet, order, TOKEN + "b", T0 + 1),
        )
        await asyncio.sleep(0.01)
        wallet.gate.set()
        self.assertEqual(sorted(await both), ["active", "paying"])
        self.assertEqual(len(wallet.calls), 1)
        self.assertEqual(self.state(order_id), "active")

    async def test_retry_after_rejection_can_succeed(self) -> None:
        answers = iter([lambda oid: failed(oid, "underpaid"), settled])
        wallet = FakeWallet(settle=lambda req: next(answers)(req["order_id"]))
        order_id, state = await self.pay(wallet)
        self.assertEqual(state, "reserved")
        order = await orders.by_id(self.db, order_id)
        again = await orders.pay(self.db, wallet, order, TOKEN, T0 + 2)
        self.assertEqual(again, "active")
        self.assertIsNone(self.order(order_id)["failure"])


PAID_AT = T0 + 1  # when the uncertain orders below moved to paying
LATER = PAID_AT + 100  # well past the unknown_order grace period


class Reconcile(Base):
    async def uncertain(self) -> dict:
        """A reserved order whose settle got no clear answer at PAID_AT."""
        order_id, _ = await self.reserve()
        order = await orders.by_id(self.db, order_id)
        wallet = FakeWallet(settle=None)
        self.assertEqual(await orders.pay(self.db, wallet, order, TOKEN, PAID_AT),
                         "uncertain")  # fmt: skip
        return order

    async def test_unknown_order_waits_out_the_grace_period(self) -> None:
        # Twice the 15 s wallet timeout: a settle sent at PAID_AT may still land.
        order = await self.uncertain()
        gone = {"code": "unknown_order", "message": "No such order."}
        unknown = FakeWallet(order=gone)
        for at, state in ((PAID_AT + 5, "uncertain"), (PAID_AT + 30, "uncertain"),
                          (PAID_AT + 31, "reserved")):  # fmt: skip
            with self.subTest(at - PAID_AT):
                state_now = await orders.reconcile(self.db, unknown, order, at)
                self.assertEqual(state_now, state)
        self.assertEqual(self.order(order["id"])["failure"], "unknown_order")
        self.assertEqual(self.link("paid-one")["status"], "reserved")

    async def test_paying_records_when_it_started(self) -> None:
        order = await self.uncertain()
        self.assertEqual(self.order(order["id"])["paying_at"], 1_800_000_001)

    async def test_reconcile_outcomes(self) -> None:
        cases = {
            "settled": (lambda oid: settled(oid), "active", "active"),
            "failed": (lambda oid: failed(oid, "mint_unavailable"),
                       "reserved", "reserved"),
            "unknown order": ({"code": "unknown_order", "message": "No such order."},
                              "reserved", "reserved"),
            "pending": (lambda oid: {"status": "pending", "order_id": oid},
                        "uncertain", "reserved"),
            "no answer": (None, "uncertain", "reserved"),
            "unauthorized": ({"code": "unauthorized", "message": "No."},
                             "uncertain", "reserved"),
        }  # fmt: skip
        for name, (answer, state, link_status) in cases.items():
            with self.subTest(name):
                self.setUp()
                order = await self.uncertain()
                wallet = FakeWallet(order=answer)
                self.assertEqual(await orders.reconcile(self.db, wallet, order, LATER),
                                 state)
                self.assertEqual(wallet.calls, [("order", order["id"])])
                self.assertEqual(self.link("paid-one")["status"], link_status)

    async def test_concurrent_reconciles_settle_once(self) -> None:
        order = await self.uncertain()
        wallet = FakeWallet(order=lambda oid: settled(oid, change=3))
        states = await asyncio.gather(
            orders.reconcile(self.db, wallet, order, LATER),
            orders.reconcile(self.db, wallet, order, LATER),
        )
        self.assertEqual(states, ["active", "active"])
        self.assertEqual(self.order(order["id"])["change_sat"], 3)
        self.assertEqual(self.link("paid-one")["status"], "active")

    async def test_paid_but_not_active_is_finished_without_the_wallet(self) -> None:
        order_id, _ = await self.reserve()
        self.force(order_id, "paid")
        wallet = FakeWallet()
        order = await orders.by_id(self.db, order_id)
        self.assertEqual(await orders.reconcile(self.db, wallet, order, LATER),
                         "active")
        self.assertEqual(wallet.calls, [])
        self.assertEqual(self.link("paid-one")["status"], "active")

    async def test_reconcile_ignores_orders_in_other_states(self) -> None:
        for state in ("reserved", "paying", "active", "expired"):
            with self.subTest(state):
                self.setUp()
                order_id, _ = await self.reserve()
                self.force(order_id, state)
                wallet = FakeWallet(order=lambda oid: settled(oid))
                order = await orders.by_id(self.db, order_id)
                self.assertEqual(await orders.reconcile(self.db, wallet, order, LATER),
                                 state)
                self.assertEqual(wallet.calls, [])


class Transitions(Base):
    """Each edge is conditional on the current state; a stale caller changes nothing."""

    async def test_activate_runs_once(self) -> None:
        order_id, _ = await self.reserve()
        self.force(order_id, "paid")
        self.assertEqual(await asyncio.gather(orders.activate(self.db, order_id),
                                              orders.activate(self.db, order_id)),
                         [True, False])  # fmt: skip
        self.assertEqual(self.link("paid-one")["status"], "active")

    async def test_activate_from_any_other_state_is_a_no_op(self) -> None:
        for state in ("reserved", "paying", "uncertain", "expired"):
            with self.subTest(state):
                self.setUp()
                order_id, _ = await self.reserve()
                self.force(order_id, state)
                self.assertFalse(await orders.activate(self.db, order_id))
                self.assertEqual(self.state(order_id), state)
                self.assertEqual(self.link("paid-one")["status"], "reserved")

    def fail_on(self, event: str) -> None:
        """Make every `event` on links abort, failing one statement of a batch."""
        self.db.conn.execute(f"CREATE TRIGGER fail BEFORE {event} ON links "
                             "BEGIN SELECT RAISE(ABORT, 'test'); END")  # fmt: skip

    async def test_activate_batch_rolls_back_as_a_whole(self) -> None:
        order_id, _ = await self.reserve()
        self.force(order_id, "paid")
        self.fail_on("UPDATE OF status")
        with self.assertRaises(sqlite3.IntegrityError):
            await orders.activate(self.db, order_id)
        self.assertEqual(self.state(order_id), "paid")
        self.assertEqual(self.link("paid-one")["status"], "reserved")

    async def test_expiry_batch_rolls_back_as_a_whole(self) -> None:
        order_id, _ = await self.reserve()
        self.fail_on("DELETE")
        with self.assertRaises(sqlite3.IntegrityError):
            await orders.sweep(self.db, T0 + 600)
        self.assertEqual(self.state(order_id), "reserved")
        self.assertEqual(self.link("paid-one")["status"], "reserved")

    async def test_start_paying_only_from_reserved(self) -> None:
        for state in ("paying", "uncertain", "paid", "active", "expired"):
            with self.subTest(state):
                self.setUp()
                order_id, _ = await self.reserve()
                self.force(order_id, state)
                self.assertFalse(await orders.start_paying(self.db, order_id, T0 + 1))
                self.assertEqual(self.state(order_id), state)

    async def test_concurrent_start_paying_one_wins(self) -> None:
        order_id, _ = await self.reserve()
        wins = await asyncio.gather(
            *(orders.start_paying(self.db, order_id, T0 + 1) for _ in range(4)))
        self.assertEqual(sorted(wins), [False, False, False, True])
        self.assertEqual(self.state(order_id), "paying")


if __name__ == "__main__":
    unittest.main()
