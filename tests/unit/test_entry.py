"""Responses when D1 fails at a specific step, using the in-memory D1."""

import asyncio
import contextlib
import io
import re
import unittest
from unittest import mock

from harness import DBError, FakeDB, Request

import entry
import links

ORIGIN = "https://tuck.test"
HX = {"hx-request": "true", "origin": ORIGIN}
# On the ticket the short URL may break after the host's slash only.
SHORT_TEXT = ('<code data-short-url><span class="short-scheme">https://</span>'
              '<bdi>tuck.test/<wbr>abc234</bdi></code>')


def post(db, body, headers):
    request = Request("POST", f"{ORIGIN}/links", body, {"origin": ORIGIN, **headers})
    with mock.patch.object(links, "new_code", side_effect=["abc234"]):
        return asyncio.run(entry.route(request, db))


def get(db, path):
    return asyncio.run(entry.route(Request("GET", f"{ORIGIN}{path}"), db))


def links_state(body):
    found = re.search(r'<section id="links"[^>]*data-state="([^"]*)"', body)
    return found[1] if found else None


class Handoff(unittest.TestCase):
    """A create hands off to its ticket and reads nothing after the insert."""

    def test_a_form_post_is_a_303_to_the_new_ticket(self):
        db = FakeDB()
        res = post(db, "url=https%3A%2F%2Fexample.com%2Fsaved&alias=", {})
        self.assertEqual(res.status, 303)
        self.assertEqual(res.headers["location"], "/links/abc234?created=1")
        self.assertEqual(db.ran, ["insert"])

    def test_an_htmx_post_redirects_the_whole_page_to_the_new_ticket(self):
        db = FakeDB()
        res = post(db, "url=https%3A%2F%2Fexample.com%2Fsaved&alias=", HX)
        self.assertEqual(res.status, 200)
        self.assertEqual(res.headers["hx-redirect"], "/links/abc234?created=1")
        self.assertEqual(res.body, "")
        self.assertEqual(db.ran, ["insert"])


IMMUTABLE = "public, max-age=31536000, immutable"


class QRCodes(unittest.TestCase):
    """The QR code for a code never changes, so it is cached for a year."""

    def stored(self):
        db = FakeDB()
        db.rows.append({"id": 1, "code": "abc234", "url": "https://example.com/x", "clicks": 7,
                        "created_at": "2026-12-19T10:42:13.000Z"})
        return db

    def test_the_svg_is_black_on_white_and_scales(self):
        db = self.stored()
        res = get(db, "/links/abc234/qr.svg")
        self.assertEqual(res.status, 200)
        self.assertEqual(res.headers["content-type"], "image/svg+xml")
        self.assertEqual(res.headers["cache-control"], IMMUTABLE)
        self.assertEqual(res.headers["x-content-type-options"], "nosniff")
        self.assertEqual(db.ran, ["ticket"])
        self.assertEqual(db.rows[0]["clicks"], 7)
        # Version 2 (25 modules) plus a 4-module quiet zone on each side; a
        # viewBox and no fixed size, so an <img> scales it.
        self.assertTrue(res.body.startswith(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 33 33">'), res.body[:120])
        self.assertIn('<path fill="#fff" d="M0 0h33v33h-33z"/>', res.body)
        self.assertIn('stroke="#000"', res.body)
        self.assertNotIn("style", res.body)

    def test_the_png_is_16_pixels_a_module(self):
        res = get(self.stored(), "/links/ABC234/qr.png")
        self.assertEqual(res.status, 200)
        self.assertEqual(res.headers["content-type"], "image/png")
        self.assertEqual(res.headers["cache-control"], IMMUTABLE)
        self.assertEqual(res.body[:8], b"\x89PNG\r\n\x1a\n")
        # IHDR: width and height, 33 modules of 16 px.
        self.assertEqual(res.body[16:24], (528).to_bytes(4, "big") * 2)

    def test_an_unknown_code_or_format_is_the_404_page(self):
        for path in ["/links/nope42/qr.svg", "/links/nope42/qr.png"]:
            res = get(self.stored(), path)
            self.assertEqual(res.status, 404, path)
            self.assertIn("Nothing is tucked here", res.body, path)
        for path in ["/links/abc234/qr.gif", "/links/abc234/qr", "/links/abc234/x/qr.png",
                     "/abc234/qr.png", "/links/links/qr.png"]:
            db = self.stored()
            self.assertEqual(get(db, path).status, 404, path)
            self.assertEqual(db.ran, [], path)

    def test_head_answers_without_a_body(self):
        res = asyncio.run(entry.route(Request("HEAD", f"{ORIGIN}/links/abc234/qr.png"), self.stored()))
        self.assertEqual((res.status, res.body, res.headers["content-type"]), (200, "", "image/png"))

    def test_other_methods_are_405(self):
        res = asyncio.run(entry.route(Request("POST", f"{ORIGIN}/links/abc234/qr.svg"), self.stored()))
        self.assertEqual((res.status, res.headers["allow"]), (405, "GET, HEAD"))


def seven(db=None):
    """Seven saved links, newest last: k7 is the newest."""
    db = db or FakeDB()
    for n in range(1, 8):
        db.rows.append({"id": n, "code": f"k{n}", "url": f"https://example.com/{n}",
                        "clicks": n, "created_at": "2026-12-19T10:42:13.000Z"})
    return db


def row_ids(body):
    return re.findall(r'<tr id="(link-\d+)"', body)


class Lists(unittest.TestCase):
    """The home page lists the five newest links; /links lists every link."""

    def test_home_shows_the_five_newest_and_links_to_all(self):
        db = seven()
        body = get(db, "/").body
        self.assertEqual(row_ids(body), ["link-7", "link-6", "link-5", "link-4", "link-3"])
        self.assertIn('<h2 id="links-title" class="links-title">Recent links</h2>', body)
        self.assertIn('<a class="button all-links" href="/links">All links<svg', body)
        self.assertIn('<a id="refresh" class="button" href="/" aria-label="Refresh"', body)
        self.assertEqual(db.ran, ["list"])

    def test_all_links_is_a_page_of_every_link_newest_first(self):
        db = seven()
        res = get(db, "/links")
        self.assertEqual(res.status, 200)
        self.assertEqual(res.headers["vary"], "HX-Request")
        self.assertEqual(res.headers["cache-control"], "no-store")
        self.assertEqual(row_ids(res.body), [f"link-{n}" for n in range(7, 0, -1)])
        self.assertIn('<h1 id="links-title" class="links-title">All links</h1>', res.body)
        self.assertIn('<a id="refresh" class="button" href="/links" aria-label="Refresh"', res.body)
        self.assertNotIn("all-links", res.body)
        self.assertNotIn('id="create-form"', res.body)
        self.assertTrue(res.body.startswith("<!doctype html>"))

    def test_each_list_answers_htmx_with_its_own_fragment(self):
        for path, ids in [("/", ["link-7", "link-6", "link-5", "link-4", "link-3"]),
                          ("/links", [f"link-{n}" for n in range(7, 0, -1)])]:
            res = asyncio.run(entry.route(Request("GET", f"{ORIGIN}{path}", headers=HX), seven()))
            self.assertEqual(res.status, 200, path)
            self.assertTrue(res.body.startswith('<section id="links"'), path)
            self.assertEqual(row_ids(res.body), ids, path)
            self.assertEqual(res.headers["vary"], "HX-Request", path)

    def test_an_empty_home_hides_nothing_but_has_no_rows(self):
        body = get(FakeDB(), "/").body
        self.assertIn('data-state="empty"', body)
        self.assertEqual(row_ids(body), [])

    def test_the_all_links_page_shows_an_unreadable_list_as_unavailable(self):
        res = get(FakeDB(fail={"list"}), "/links")
        self.assertEqual(res.status, 503)
        self.assertIn('data-state="unavailable"', res.body)
        self.assertIn('<h1 id="links-title" class="links-title">All links</h1>', res.body)

    def test_one_trailing_slash_is_the_same_page(self):
        # /abc234/ and /links/abc234/ are tolerated, so /links/ is too.
        res = get(seven(), "/links/")
        self.assertEqual(res.status, 200)
        self.assertEqual(row_ids(res.body), [f"link-{n}" for n in range(7, 0, -1)])
        self.assertIn('<h1 id="links-title" class="links-title">All links</h1>', res.body)
        res = asyncio.run(entry.route(Request("DELETE", f"{ORIGIN}/links/"), seven()))
        self.assertEqual((res.status, res.headers["allow"]), (405, "GET, HEAD, POST"))
        request = Request("POST", f"{ORIGIN}/links/", "url=https%3A%2F%2Fexample.com%2F&alias=",
                          {"origin": ORIGIN})
        with mock.patch.object(links, "new_code", side_effect=["abc234"]):
            res = asyncio.run(entry.route(request, FakeDB()))
        self.assertEqual((res.status, res.headers["location"]), (303, "/links/abc234?created=1"))

    def test_head_of_all_links_has_no_body(self):
        res = asyncio.run(entry.route(Request("HEAD", f"{ORIGIN}/links"), seven()))
        self.assertEqual((res.status, res.body), (200, ""))


class Tickets(unittest.TestCase):
    def stored(self, url="https://example.com/x?q=1#f"):
        db = FakeDB()
        db.rows.append({"id": 1, "code": "abc234", "url": url, "clicks": 7,
                        "created_at": "2026-12-19T10:42:13.000Z"})
        return db

    def test_a_ticket_shows_the_link_and_counts_nothing(self):
        db = self.stored()
        res = get(db, "/links/abc234")
        self.assertEqual(res.status, 200)
        self.assertEqual(db.ran, ["ticket"])
        self.assertEqual(db.rows[0]["clicks"], 7)
        self.assertIn(SHORT_TEXT, res.body)
        self.assertIn('<a class="button ticket-open" href="https://tuck.test/abc234" '
                      'target="_blank" rel="noopener noreferrer" '
                      'aria-label="Open https://tuck.test/abc234 in a new tab" '
                      'title="Open https://tuck.test/abc234 in a new tab">', res.body)
        self.assertIn("<dt>Goes to</dt><dd>https://example.com/x?q=1#f</dd>", res.body)
        self.assertIn("<dt>Code</dt><dd>abc234</dd>", res.body)
        self.assertIn('<dt>Created</dt><dd><time datetime="2026-12-19T10:42:13.000Z">'
                      "19 Dec 2026, 10:42 UTC</time></dd>", res.body)
        self.assertIn("<dt>Clicks</dt><dd data-count>7</dd>", res.body)
        self.assertIn('data-copy="https://tuck.test/abc234"', res.body)
        self.assertIn('data-share="https://tuck.test/abc234"', res.body)
        self.assertIn('<a class="qr-link" href="/links/abc234/qr.svg" '
                      'aria-label="Show the QR code for https://tuck.test/abc234 full size">'
                      '<img id="qr-code" class="qr-code" src="/links/abc234/qr.svg" '
                      'alt="QR code for https://tuck.test/abc234"></a>', res.body)
        self.assertIn('<dialog id="qr-dialog" class="qr-dialog" '
                      'aria-label="QR code for https://tuck.test/abc234">\n'
                      '<img class="qr-large" src="/links/abc234/qr.svg" '
                      'alt="QR code for https://tuck.test/abc234">', res.body)
        self.assertIn('<form method="dialog"><button class="button qr-close">Close</button>'
                      '</form>\n</dialog>', res.body)
        self.assertNotIn("Shorten another", res.body)
        self.assertIn('<a id="save-image" class="button" href="/links/abc234/qr.png" '
                      'download="tuck-abc234.png">', res.body)
        self.assertNotIn("data-qr", res.body)

    def test_only_a_ticket_after_a_create_has_the_badge_and_focuses_its_heading(self):
        created = get(self.stored(), "/links/abc234?created=1").body
        self.assertIn('<h1 class="ticket-title" tabindex="-1" autofocus>'
                      '<span class="badge">Created</span> ' + SHORT_TEXT + "</h1>", created)
        self.assertEqual(created.count(" autofocus"), 1)
        reopened = get(self.stored(), "/links/abc234").body
        self.assertIn('<h1 class="ticket-title" tabindex="-1">' + SHORT_TEXT + "</h1>", reopened)
        self.assertNotIn("autofocus", reopened)

    def test_the_destination_is_escaped_text_and_never_a_link(self):
        body = get(self.stored("https://example.com/<b>x</b>\"onmouseover=\""), "/links/abc234").body
        self.assertIn("<dd>https://example.com/&lt;b&gt;x&lt;/b&gt;&quot;onmouseover=&quot;</dd>", body)
        self.assertNotIn('href="https://example.com', body)

    def test_the_code_is_matched_like_a_redirect(self):
        self.assertEqual(get(self.stored(), "/links/ABC234/").status, 200)

    def test_an_unknown_or_malformed_code_is_the_404_page(self):
        for path in ["/links/nope42", "/links/links", "/links/a", "/links/abc234/x", "/links//"]:
            db = self.stored()
            res = get(db, path)
            self.assertEqual(res.status, 404, path)
            self.assertIn("Nothing is tucked here", res.body, path)
        self.assertEqual(db.ran, [])

    def test_head_answers_without_a_body(self):
        res = asyncio.run(entry.route(Request("HEAD", f"{ORIGIN}/links/abc234"), self.stored()))
        self.assertEqual((res.status, res.body), (200, ""))

    def test_other_methods_are_405(self):
        res = asyncio.run(entry.route(Request("POST", f"{ORIGIN}/links/abc234"), self.stored()))
        self.assertEqual((res.status, res.headers["allow"]), (405, "GET, HEAD"))


class Outages(unittest.TestCase):
    def test_the_home_page_reads_only_the_list_and_ignores_created(self):
        db = FakeDB()
        res = get(db, "/?created=abc234")
        self.assertEqual(db.ran, ["list"])
        self.assertNotIn("abc234", res.body)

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
        self.assertNotIn("hx-retarget", res.headers)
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
