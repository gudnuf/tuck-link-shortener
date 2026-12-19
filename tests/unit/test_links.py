"""Code rules and the random-code retry loop, with the generator injected."""

import asyncio
import unittest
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
            self.assertEqual(create(db)["code"], "abc234")
        self.assertEqual(db.ran, ["insert"])

    def test_a_taken_code_is_retried(self):
        db = FakeDB()
        db.rows.append(TAKEN)
        with generator(["taken2", "fresh3"]):
            self.assertEqual(create(db)["code"], "fresh3")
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


class CodeFormat(unittest.TestCase):
    def test_a_trailing_newline_does_not_match(self):
        self.assertIsNotNone(links.CODE_RE.match("demo-day"))
        self.assertIsNone(links.CODE_RE.match("demo-day\n"))


if __name__ == "__main__":
    unittest.main()
