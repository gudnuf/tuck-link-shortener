"""Responses when D1 fails at a specific step, using the in-memory D1."""

import asyncio
import contextlib
import io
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

    def test_a_failed_save_does_not_mark_the_url_invalid(self):
        res = post(FakeDB(fail={"insert", "list"}), "url=https%3A%2F%2Fexample.com%2Fx&alias=", {})
        self.assertEqual(res.status, 503)
        self.assertNotIn("aria-invalid", res.body)
        self.assertNotIn(" autofocus", res.body)

    def test_the_home_page_renders_with_the_list_unavailable(self):
        res = get(FakeDB(fail={"list"}), "/")
        self.assertEqual(res.status, 503)
        self.assertIn('id="create-form"', res.body)
        self.assertEqual(links_state(res.body), "unavailable")


class NoScriptCreate(unittest.TestCase):
    SAVED = ('Saved: <code data-short-url>https://tuck.test/abc234</code>')

    def test_a_saved_link_is_shown_when_the_page_cannot_read_the_list(self):
        db = FakeDB()
        res = post(db, "url=https%3A%2F%2Fexample.com%2Fsaved&alias=", {})
        self.assertEqual(res.status, 303)
        self.assertEqual(res.headers["location"], "/?created=abc234")
        db.fail = {"list"}
        page = get(db, res.headers["location"])
        self.assertEqual(page.status, 503)
        self.assertEqual(links_state(page.body), "unavailable")
        self.assertIn(self.SAVED, page.body)
        self.assertIn('data-copy="https://tuck.test/abc234" aria-label="Copy https://tuck.test/abc234"', page.body)
        self.assertIn('href="https://tuck.test/abc234" target="_blank" rel="noopener" '
                      'aria-label="Open https://tuck.test/abc234" autofocus', page.body)

    def test_a_created_value_that_is_not_a_code_is_not_shown(self):
        for created in ["%3Cb%3Ex%3C%2Fb%3E", "ab", "abc234%0A", "links"]:
            page = get(FakeDB(fail={"list"}), f"/?created={created}")
            self.assertEqual(page.status, 503, created)
            self.assertNotIn("Saved:", page.body, created)
            self.assertNotIn("<b>x", page.body, created)


class FailureLog(unittest.TestCase):
    def test_a_failure_logs_its_traceback_and_path_but_no_request_data(self):
        db = FakeDB(fail={"redirect"})
        worker = entry.Default()
        worker.env = mock.Mock(DB=db)
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            res = asyncio.run(worker.fetch(Request("GET", f"{ORIGIN}/abc234?secret=1")))
        self.assertEqual(res.status, 503)
        log = err.getvalue()
        self.assertIn("tuck: GET /abc234 failed", log)
        self.assertIn("Traceback", log)
        self.assertIn("D1_ERROR: redirect failed", log)
        self.assertNotIn("secret", log)

    def test_a_failed_save_and_a_failed_list_read_are_logged(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            post(FakeDB(fail={"insert"}), "url=https%3A%2F%2Fexample.com%2Fprivate&alias=", {})
            get(FakeDB(fail={"list"}), "/")
        log = err.getvalue()
        self.assertIn("D1_ERROR: insert failed", log)
        self.assertIn("D1_ERROR: list failed", log)
        self.assertNotIn("example.com/private", log)


if __name__ == "__main__":
    unittest.main()
