"""Responses when D1 fails at a specific step, using the in-memory D1."""

import asyncio
import re
import unittest
from unittest import mock

from harness import FakeDB, Request

import entry
import links

ORIGIN = "https://tuck.test"
HX = {"hx-request": "true", "origin": ORIGIN}


def post(db, body, headers):
    request = Request("POST", f"{ORIGIN}/links", body, {"origin": ORIGIN, **headers})
    with mock.patch.object(links, "new_code", side_effect=["abc234"]):
        return asyncio.run(entry.route(request, db))


def get(db, path):
    return asyncio.run(entry.route(Request("GET", f"{ORIGIN}{path}"), db))


def links_state(body):
    found = re.search(r'<section id="links"[^>]*data-state="([^"]*)"', body)
    return found[1] if found else None


class CommittedCreate(unittest.TestCase):
    def test_list_read_failing_after_the_insert_still_reports_success(self):
        db = FakeDB(fail={"list"})
        res = post(db, "url=https%3A%2F%2Fexample.com%2Fsaved&alias=", HX)
        self.assertEqual(res.status, 201)
        self.assertEqual(db.ran, ["insert", "list"])
        self.assertIn('<code data-short-url>https://tuck.test/abc234</code>', res.body)
        self.assertIn("Short link created", res.body)
        self.assertEqual(links_state(res.body), "unavailable")
        self.assertIn("The full list could not load. Refresh to try again.", res.body)
        self.assertIn('hx-swap-oob="true"', res.body)


class Outages(unittest.TestCase):
    def test_an_invalid_post_keeps_both_fields_and_its_message(self):
        db = FakeDB(fail={"list"})
        res = post(db, "url=example.com%2Fx&alias=My-Alias", {})
        self.assertEqual(res.status, 422)
        self.assertIn('value="example.com/x"', res.body)
        self.assertIn('value="My-Alias"', res.body)
        self.assertIn("Add https:// to the start of the link.", res.body)
        self.assertEqual(links_state(res.body), "unavailable")

    def test_a_failed_save_page_still_has_the_list_container(self):
        db = FakeDB(fail={"insert", "list"})
        res = post(db, "url=https%3A%2F%2Fexample.com%2Fx&alias=", {})
        self.assertEqual(res.status, 503)
        self.assertIn('value="https://example.com/x"', res.body)
        self.assertEqual(links_state(res.body), "unavailable")

    def test_the_home_page_renders_with_the_list_unavailable(self):
        res = get(FakeDB(fail={"list"}), "/")
        self.assertEqual(res.status, 503)
        self.assertIn('id="create-form"', res.body)
        self.assertEqual(links_state(res.body), "unavailable")


if __name__ == "__main__":
    unittest.main()
