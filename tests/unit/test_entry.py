"""Responses when D1 fails at a specific step, using the in-memory D1."""

import asyncio
import contextlib
import io
import re
import time
import unittest
from unittest import mock

from harness import DBError, FakeDB, Request

import entry
import links

ORIGIN = "https://tuck.test"
HX = {"hx-request": "true", "origin": ORIGIN}
SHORT_TEXT = ('<code data-short-url><span class="visually-hidden">https://</span>'
              '<span class="short-host"><bdi>tuck.test/</bdi></span>'
              '<span class="short-code">abc234</span></code>')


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
        self.assertIn(SHORT_TEXT, res.body)
        self.assertIn("Short link created", res.body)
        self.assertEqual(links_state(res.body), "unavailable")
        self.assertIn("The full list could not load. Refresh to try again.", res.body)
        self.assertIn('hx-swap-oob="true"', res.body)


class SlowListAfterCommit(unittest.TestCase):
    """The client gives up after 10 s, so a committed save must answer first."""

    def test_the_save_budget_leaves_room_inside_the_client_timeout(self):
        self.assertLessEqual(entry.SAVE_BUDGET, 8.0)

    def test_a_list_read_that_outlasts_the_budget_still_returns_the_saved_row(self):
        db = FakeDB(slow={"list": 3.0})
        with mock.patch.object(entry, "SAVE_BUDGET", 0.2, create=True), \
                contextlib.redirect_stderr(io.StringIO()):
            start = time.monotonic()
            res = post(db, "url=https%3A%2F%2Fexample.com%2Fslow&alias=", HX)
            elapsed = time.monotonic() - start
        self.assertLess(elapsed, 1.0)
        self.assertEqual(res.status, 201)
        self.assertEqual(len(db.rows), 1)
        self.assertIn(SHORT_TEXT, res.body)
        self.assertEqual(links_state(res.body), "unavailable")
        self.assertIn("Short link created", res.body)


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
        self.assertEqual(res.body.count(" autofocus"), 1)
        self.assertIn('<button class="button button-primary" type="submit" '
                      'data-pending-label="Shortening…" aria-describedby="form-error" '
                      'autofocus>Shorten</button>', res.body)

    def test_a_failed_htmx_save_focuses_shorten_and_announces_the_error(self):
        res = post(FakeDB(fail={"insert"}), "url=https%3A%2F%2Fexample.com%2Fx&alias=", HX)
        self.assertEqual(res.status, 503)
        self.assertEqual(res.headers["hx-retarget"], "#create-form")
        self.assertIn('aria-describedby="form-error" autofocus>Shorten</button>', res.body)
        self.assertIn('<div id="announce" hx-swap-oob="innerHTML">Something went wrong '
                      'saving your link. Try again.</div>', res.body)

    def test_an_invalid_htmx_post_announces_nothing_out_of_band(self):
        res = post(FakeDB(), "url=example.com&alias=", HX)
        self.assertEqual(res.status, 422)
        self.assertNotIn("hx-swap-oob", res.body)
        self.assertNotIn('aria-describedby="form-error" autofocus>Shorten', res.body)

    def test_the_home_page_renders_with_the_list_unavailable(self):
        res = get(FakeDB(fail={"list"}), "/")
        self.assertEqual(res.status, 503)
        self.assertIn('id="create-form"', res.body)
        self.assertEqual(links_state(res.body), "unavailable")


class NoScriptCreate(unittest.TestCase):
    # ?created= is only a query parameter: nothing proves the save happened.
    UNCONFIRMED = ('Tuck could not confirm this link was saved. Open it to check: '
                   '<a class="short" href="https://tuck.test/abc234" target="_blank" '
                   'rel="noopener noreferrer" '
                   'aria-label="https://tuck.test/abc234 (opens in a new tab)" autofocus>'
                   + SHORT_TEXT + '</a>')

    def test_a_saved_link_is_shown_when_the_page_cannot_read_the_list(self):
        db = FakeDB()
        res = post(db, "url=https%3A%2F%2Fexample.com%2Fsaved&alias=", {})
        self.assertEqual(res.status, 303)
        self.assertEqual(res.headers["location"], "/?created=abc234")
        db.fail = {"list"}
        page = get(db, res.headers["location"])
        self.assertEqual(page.status, 503)
        self.assertEqual(links_state(page.body), "unavailable")
        self.assertIn(self.UNCONFIRMED, page.body)
        self.assertNotIn("Saved:", page.body)
        self.assertIn('data-copy="https://tuck.test/abc234" aria-label="Copy https://tuck.test/abc234" '
                      'title="Copy"', page.body)
        self.assertNotIn(">Open<", page.body)

    def test_a_made_up_code_is_never_reported_as_saved(self):
        page = get(FakeDB(fail={"list"}), "/?created=made-up")
        self.assertEqual(page.status, 503)
        self.assertNotIn("Saved:", page.body)
        self.assertIn("Tuck could not confirm this link was saved. Open it to check: "
                      '<a class="short" href="https://tuck.test/made-up"', page.body)

    def test_a_created_value_that_is_not_a_code_is_not_shown(self):
        for created in ["%3Cb%3Ex%3C%2Fb%3E", "ab", "abc234%0A", "links"]:
            page = get(FakeDB(fail={"list"}), f"/?created={created}")
            self.assertEqual(page.status, 503, created)
            self.assertNotIn("could not confirm", page.body, created)
            self.assertNotIn("<b>x", page.body, created)


class Redirects(unittest.TestCase):
    DEST = "https://example.com/x?q=1#f"

    def stored(self):
        db = FakeDB()
        db.rows.append({"id": 1, "code": "abc234", "url": self.DEST, "clicks": 0})
        return db

    def test_get_is_an_uncached_302_to_the_stored_url_and_counts(self):
        db = self.stored()
        res = get(db, "/abc234")
        self.assertEqual(res.status, 302)
        self.assertEqual(res.headers["location"], "https://example.com/x?q=1#f")
        self.assertEqual(res.headers["cache-control"], "no-store")
        self.assertEqual(db.ran, ["redirect"])

    def test_head_looks_the_code_up_without_counting(self):
        db = self.stored()
        res = asyncio.run(entry.route(Request("HEAD", f"{ORIGIN}/abc234"), db))
        self.assertEqual(res.status, 302)
        self.assertEqual(db.ran, ["lookup"])


class Guardrails(unittest.TestCase):
    def test_a_cross_site_post_is_403_and_inserts_nothing(self):
        db = FakeDB()
        res = post(db, "url=https%3A%2F%2Fexample.com%2Fx&alias=", {"origin": "https://evil.test"})
        self.assertEqual(res.status, 403)
        self.assertEqual(db.ran, [])

    def test_a_hostile_destination_is_listed_as_escaped_text(self):
        db = FakeDB()
        post(db, "url=https%3A%2F%2Fexample.com%2F%3Cscript%3Ex%3C%2Fscript%3E&alias=", {})
        page = get(db, "/").body
        self.assertIn("https://example.com/&lt;script&gt;x&lt;/script&gt;", page)
        self.assertNotIn("<script>x", page)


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
        self.assertIn("tuck: GET /abc234 failed: DBError", log)
        self.assertIn("Traceback (most recent call last):", log)
        self.assertIn('entry.py", line', log)
        self.assertNotIn("secret", log)

    def test_a_failed_save_and_a_failed_list_read_are_logged(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            post(FakeDB(fail={"insert"}), "url=https%3A%2F%2Fexample.com%2Fprivate&alias=", {})
            get(FakeDB(fail={"list"}), "/")
        log = err.getvalue()
        self.assertIn("tuck: save failed: DBError", log)
        self.assertIn("tuck: list read failed: DBError", log)
        self.assertNotIn("example.com/private", log)

    def test_an_exception_message_and_its_cause_never_reach_the_log(self):
        # An adapter may echo bound values in its messages; Tuck cannot vet them.
        try:
            raise ValueError("cause https://example.com/private?token=CAUSE-SECRET")
        except ValueError as cause:
            error = DBError("D1_ERROR bound https://example.com/private?token=MSG-SECRET")
            error.__cause__ = cause
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            res = post(FakeDB(fail={"insert"}, error=error),
                       "url=https%3A%2F%2Fexample.com%2Fprivate%3Ftoken%3DMSG-SECRET&alias=", {})
        self.assertEqual(res.status, 503)
        log = err.getvalue()
        self.assertIn("tuck: save failed: DBError", log)
        self.assertIn("Traceback (most recent call last):", log)
        self.assertNotIn("SECRET", log)
        self.assertNotIn("example.com/private", log)
        self.assertNotIn("ValueError", log)


if __name__ == "__main__":
    unittest.main()
