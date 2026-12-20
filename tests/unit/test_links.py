"""Codes, destinations, aliases and the click counter, with the generator injected."""

import asyncio
import sqlite3
import unittest
from pathlib import Path
from unittest import mock

from harness import FakeDB

import links

TAKEN = {"id": 1, "code": "taken2", "url": "https://a.com/", "clicks": 0}


def generator(codes):
    return mock.patch.object(links, "new_code", side_effect=codes)


def create(db):
    return asyncio.run(links.create(db, "https://example.com/x", None))


class RandomCodes(unittest.TestCase):
    def test_a_reserved_word_is_skipped_without_an_insert(self):
        db = FakeDB()
        with generator(["assets", "abc234"]):
            self.assertEqual(create(db), "abc234")
        self.assertEqual(db.ran, ["insert"])

    def test_a_taken_code_is_retried(self):
        db = FakeDB()
        db.rows.append(TAKEN)
        with generator(["taken2", "fresh3"]):
            self.assertEqual(create(db), "fresh3")
        self.assertEqual(db.ran, ["insert", "insert"])

    def test_five_failed_attempts_give_up_with_503(self):
        db = FakeDB()
        db.rows.append(TAKEN)
        with generator(["taken2"] * 5 + ["never9"]) as gen, self.assertRaises(links.Rejected) as caught:
            create(db)
        self.assertEqual(caught.exception.status, 503)
        self.assertEqual(str(caught.exception), "Something went wrong saving your link. Try again.")
        self.assertEqual(gen.call_count, 5)
        self.assertEqual(db.ran, ["insert"] * 5)

    def test_codes_are_six_symbols_from_the_alphabet(self):
        with mock.patch.object(links.secrets, "choice", side_effect=list("k2m9xz")) as choice:
            self.assertEqual(links.new_code(), "k2m9xz")
        choice.assert_called_with("abcdefghijkmnpqrstuvwxyz23456789")


def refusal(raw, own_origin="https://tuck.test"):
    try:
        return links.normalize_url(raw, own_origin=own_origin)
    except links.Rejected as error:
        return str(error)


class Destinations(unittest.TestCase):
    def test_the_query_and_fragment_are_kept_exactly(self):
        self.assertEqual(links.normalize_url("https://example.com/x?q=1#f", own_origin="https://tuck.test"),
                         "https://example.com/x?q=1#f")

    def test_a_link_without_a_scheme_gets_https(self):
        for raw, url in [("example.com/x", "https://example.com/x"),
                         ("localhost:3000/x", "https://localhost:3000/x")]:
            self.assertEqual(refusal(raw), url, raw)

    def test_a_prepended_https_still_meets_the_rules(self):
        self.assertEqual(refusal("localhost:8787/x", own_origin="http://localhost:8787"),
                         "That link points back to Tuck. Use a link to another site.")
        self.assertEqual(refusal("example/x"), "Use a full domain name, like example.com.")

    def test_only_http_and_https_are_accepted(self):
        for raw in ["javascript:alert(1)", "ftp://example.com:21/file", "mailto:a@example.com"]:
            self.assertEqual(refusal(raw), "Use an http or https link.", raw)

    def test_credentials_in_the_link_are_refused(self):
        self.assertEqual(refusal("https://user:pw@example.com/"),
                         "Remove the username and password from the link.")

    def test_tucks_own_host_is_refused(self):
        self.assertEqual(refusal("https://tuck.test/x"),
                         "That link points back to Tuck. Use a link to another site.")

    def test_a_loopback_address_on_tucks_port_is_refused(self):
        self.assertEqual(refusal("http://127.0.0.1:8787/x", own_origin="http://localhost:8787"),
                         "That link points back to Tuck. Use a link to another site.")


class Aliases(unittest.TestCase):
    def test_an_alias_is_trimmed_and_lowercased(self):
        self.assertEqual(links.parse_alias(" Demo-Day "), "demo-day")

    def test_a_bad_alias_names_the_problem_then_the_rule(self):
        for raw, problem in [
            # Each message fits two lines at 360px: at most two problems named.
            ("my launch!", "That alias has a space and “!”."),
            ("a_b", "That alias has “_”."),
            ("ok?x#", "That alias has “?” and “#”."),
            ("a_b.c!d", "That alias has “_” and more."),
            ("ab", "That alias is too short."),
            ("w" * 33, "That alias is too long."),
            ("-launch", "That alias starts with “-”."),
            ("launch-", "That alias ends with “-”."),
            # The Kelvin sign lowercases to an ASCII "k": refused as typed.
            ("\u212ait", "That alias has “\u212a”."),
        ]:
            with self.assertRaises(links.Rejected) as caught:
                links.parse_alias(raw)
            self.assertEqual(str(caught.exception),
                             f"{problem} Use 3–32 letters, digits or hyphens.", raw)
            self.assertEqual((caught.exception.status, caught.exception.field), (422, "alias"))

    def test_a_reserved_alias_is_409(self):
        with self.assertRaises(links.Rejected) as caught:
            links.parse_alias("links")
        self.assertEqual(caught.exception.status, 409)


class CodeFormat(unittest.TestCase):
    def test_a_trailing_newline_does_not_match(self):
        self.assertIsNotNone(links.CODE_RE.match("demo-day"))
        self.assertIsNone(links.CODE_RE.match("demo-day\n"))


class Counter(unittest.TestCase):
    """The real migration and statements on sqlite3, which D1 runs."""

    def test_each_get_adds_one_and_head_adds_none(self):
        db = sqlite3.connect(":memory:")
        db.executescript((Path(__file__).parents[2] / "migrations/0001_links.sql").read_text())
        db.execute(links.INSERT, ("demo", "https://example.com/x")).fetchall()
        for _ in range(2):
            self.assertEqual(db.execute(links.REDIRECT, ("demo",)).fetchall(), [("https://example.com/x",)])
        self.assertEqual(db.execute(links.LOOKUP, ("demo",)).fetchall(), [("https://example.com/x",)])
        self.assertEqual(db.execute(links.TICKET, ("demo",)).fetchall()[0][:3],
                         ("demo", "https://example.com/x", 2))
        self.assertEqual(db.execute("SELECT clicks FROM links").fetchall(), [(2,)])


if __name__ == "__main__":
    unittest.main()
