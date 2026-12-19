"""Notes (docs/notes/PLAN.md) against real SQLite with the migrations applied.

Expected values are literals written from the plan, never produced by the
code under test.
"""

import asyncio
import contextlib
import io
import re
import unittest
from unittest import mock
from urllib.parse import urlencode

from harness import SqliteDB, Request

import entry
import links
import notes

ORIGIN = "https://tuck.test"
SAME = {"origin": ORIGIN, "content-type": "application/x-www-form-urlencoded"}
FOREIGN = {"origin": "https://evil.example"}
PASSWORD = "correct horse"


def run(db, method, path, fields=None, headers=None, codes=("abc234",)):
    body = urlencode(fields) if fields is not None else ""
    request = Request(method, f"{ORIGIN}{path}", body, {**SAME, **(headers or {})})
    with mock.patch.object(links, "new_code", side_effect=list(codes)):
        return asyncio.run(entry.route(request, db))


def create(db, body="# Hi", password=PASSWORD, alias="", codes=("abc234",)):
    return run(db, "POST", "/notes", {"body": body, "password": password, "alias": alias},
               codes=codes)


def note(db, code="abc234"):
    rows = db.query("SELECT * FROM notes WHERE code = ?", code)
    return rows[0] if rows else None


def error_text(body):
    found = re.search(r'<p id="form-error"[^>]*>([\s\S]*?)</p>', body)
    assert found, "the page has #form-error"
    return re.sub(r"<[^>]*>", "", found[1]).strip()


class Create(unittest.TestCase):
    def test_a_note_is_stored_with_a_salted_slow_hash_and_no_password(self):
        db = SqliteDB()
        res = create(db, body="line one\r\nline two")
        self.assertEqual(res.status, 303)
        self.assertEqual(res.headers["location"], "/?created=abc234")
        row = note(db)
        self.assertEqual(row["body"], "line one\nline two")
        self.assertRegex(row["salt"], r"^[0-9a-f]{32}\Z")
        self.assertRegex(row["hash"], r"^[0-9a-f]{64}\Z")
        self.assertEqual(row["iterations"], 100_000)
        self.assertEqual((row["views"], row["failures"], row["locked_until"]), (0, 0, 0))
        self.assertNotIn(PASSWORD, repr(row))

    def test_two_notes_with_one_password_get_different_salts_and_hashes(self):
        db = SqliteDB()
        create(db, codes=("abc234",))
        create(db, codes=("abc235",))
        a, b = note(db, "abc234"), note(db, "abc235")
        self.assertNotEqual(a["salt"], b["salt"])
        self.assertNotEqual(a["hash"], b["hash"])

    def test_an_alias_is_lowercased_and_used_as_the_code(self):
        db = SqliteDB()
        res = create(db, alias="Team-Notes")
        self.assertEqual(res.headers["location"], "/?created=team-notes")
        self.assertIsNotNone(note(db, "team-notes"))

    def test_the_create_form_page(self):
        res = run(SqliteDB(), "GET", "/notes")
        self.assertEqual(res.status, 200)
        self.assertIn('<form id="note-form"', res.body)
        self.assertIn('action="/notes" method="post"', res.body)
        self.assertIn('<input id="password" name="password" type="password"', res.body)
        self.assertEqual(res.headers["cache-control"], "no-store")


HX = {"hx-request": "true"}


class Editor(unittest.TestCase):
    def test_the_header_links_to_the_editor_on_every_page(self):
        for path in ["/", "/notes", "/no-such-code"]:
            res = run(SqliteDB(), "GET", path)
            self.assertIn('<a class="button note-link" href="/notes">New note</a>', res.body, path)

    def test_the_editor_previews_only_the_body_as_you_type(self):
        res = run(SqliteDB(), "GET", "/notes")
        self.assertIn('hx-post="/notes/preview" hx-trigger="input changed delay:300ms" '
                      'hx-params="body" hx-target="#note-preview" hx-swap="outerHTML" '
                      'hx-sync="this:replace"', res.body)
        self.assertIn('<div id="note-preview" class="note-body">\n</div>', res.body)
        self.assertIn('data-save-error="Tuck could not save that note. Try again."', res.body)
        self.assertIn('<div id="announce" class="visually-hidden" role="status" '
                      'aria-live="polite"></div>', res.body)

    def test_a_rejected_form_shows_the_preview_of_the_kept_body(self):
        res = create(SqliteDB(), body="**kept**", password="short")
        self.assertIn('<div id="note-preview" class="note-body">\n'
                      "<p><strong>kept</strong></p>\n</div>", res.body)

    def test_htmx_create_swaps_in_the_saved_link_and_announces_it(self):
        db = SqliteDB()
        res = run(db, "POST", "/notes", {"body": "x", "password": PASSWORD, "alias": ""}, HX)
        self.assertEqual(res.status, 201)
        self.assertTrue(res.body.startswith('<div id="note-created" class="note-created">'))
        self.assertNotIn("<html", res.body)
        self.assertIn("<code data-short-url>https://tuck.test/abc234</code>", res.body)
        self.assertIn('data-copy="https://tuck.test/abc234" '
                      'aria-label="Copy https://tuck.test/abc234" autofocus>Copy</button>',
                      res.body)
        self.assertIn('<a class="button open" href="https://tuck.test/abc234" '
                      'target="_blank" rel="noopener"', res.body)
        self.assertIn('<div id="announce" hx-swap-oob="innerHTML">Note saved</div>', res.body)
        self.assertNotIn(PASSWORD, res.body)

    def test_htmx_errors_swap_the_form_in_place(self):
        for fields, status in [({"body": ""}, 422), ({"alias": "links"}, 409)]:
            res = run(SqliteDB(), "POST", "/notes",
                      {"body": "x", "password": PASSWORD, "alias": "", **fields}, HX)
            self.assertEqual(res.status, status, fields)
            self.assertEqual(res.headers["hx-retarget"], "#note-form")
            self.assertEqual(res.headers["hx-reswap"], "outerHTML")
            self.assertTrue(res.body.startswith('<form id="note-form"'), fields)
            self.assertNotIn(PASSWORD, res.body)


class ListRows(unittest.TestCase):
    def test_a_note_is_listed_with_its_short_link_the_word_note_and_its_views(self):
        db = SqliteDB()
        run(db, "POST", "/links", {"url": "https://example.com/first", "alias": ""},
            codes=("lnk234",))
        create(db, body="secret body", alias="team-note")
        page = run(db, "GET", "/").body
        self.assertIn('<tr id="note-1" class="link" role="row" data-kind="note" '
                      'style="view-transition-name: note-1">', page)
        self.assertIn('<tr id="link-1" class="link" role="row" '
                      'style="view-transition-name: link-1">', page)
        self.assertLess(page.index('id="note-1"'), page.index('id="link-1"'))
        self.assertIn('<code data-short-url>https://tuck.test/team-note</code>', page)
        self.assertIn('<span class="link-url" title="Note">Note</span>', page)
        self.assertNotIn("secret body", page)
        run(db, "POST", "/team-note", {"password": PASSWORD})
        fragment = run(db, "GET", "/links", headers=HX).body
        found = re.search(r'id="note-1"[\s\S]*?<span data-count>(\d+)</span>', fragment)
        self.assertEqual(found[1], "1")

    def test_created_marks_a_note_row_just_created(self):
        db = SqliteDB()
        create(db)
        page = run(db, "GET", "/?created=abc234").body
        self.assertIn('<tr id="note-1" class="link" role="row" data-kind="note" '
                      'data-state="just-created"', page)


class Namespace(unittest.TestCase):
    def test_a_note_alias_taken_by_a_link_is_409(self):
        db = SqliteDB()
        self.assertEqual(run(db, "POST", "/links",
                             {"url": "https://example.com/", "alias": "shared"}).status, 303)
        res = create(db, alias="shared")
        self.assertEqual(res.status, 409)
        self.assertEqual(error_text(res.body), "That alias is taken. Try another.")
        self.assertIsNone(note(db, "shared"))

    def test_a_link_alias_taken_by_a_note_is_409(self):
        db = SqliteDB()
        create(db, alias="shared")
        res = run(db, "POST", "/links", {"url": "https://example.com/", "alias": "shared"})
        self.assertEqual(res.status, 409)
        self.assertEqual(db.query("SELECT count(*) AS n FROM links")[0]["n"], 0)

    def test_a_random_code_held_by_a_link_is_retried(self):
        db = SqliteDB()
        run(db, "POST", "/links", {"url": "https://example.com/", "alias": ""}, codes=("abc234",))
        res = create(db, codes=("abc234", "abc235"))
        self.assertEqual(res.headers["location"], "/?created=abc235")

    def test_notes_is_reserved(self):
        res = run(SqliteDB(), "POST", "/links", {"url": "https://example.com/", "alias": "notes"})
        self.assertEqual(res.status, 409)
        self.assertIn("That alias is reserved. Try another.", res.body)


class Validation(unittest.TestCase):
    CASES = [
        ({"body": ""}, 422, "Write something in the note."),
        ({"body": " \r\n\t "}, 422, "Write something in the note."),
        ({"body": "x" * 20_001}, 422, "Keep the note to 20,000 characters or fewer."),
        ({"body": "ab\r\n" * 6_667}, 422, "Keep the note to 20,000 characters or fewer."),
        ({"password": "1234567"}, 422, "Use a password of at least 8 characters."),
        ({"password": ""}, 422, "Use a password of at least 8 characters."),
        ({"alias": "a"}, 422, links.ALIAS_RULE),
        ({"alias": "links"}, 409, "That alias is reserved. Try another."),
    ]

    def test_each_rejected_row_keeps_the_input_but_never_the_password(self):
        for change, status, message in self.CASES:
            db = SqliteDB()
            fields = {"body": "keep <me>", "password": "secret-pass-1", "alias": "kept", **change}
            res = run(db, "POST", "/notes", fields)
            self.assertEqual(res.status, status, change)
            self.assertEqual(error_text(res.body), message, change)
            self.assertNotIn("secret-pass-1", res.body, change)
            if "body" not in change:
                self.assertIn(">\nkeep &lt;me&gt;</textarea>", res.body, change)
            if "alias" not in change:
                self.assertIn('value="kept"', res.body, change)
            self.assertEqual(db.query("SELECT count(*) AS n FROM notes")[0]["n"], 0, change)

    def test_the_limits_themselves_are_accepted(self):
        db = SqliteDB()
        self.assertEqual(create(db, body="x" * 20_000, password="12345678").status, 303)
        self.assertEqual(len(note(db)["body"]), 20_000)
        db = SqliteDB()
        self.assertEqual(create(db, body="ab\r\n" * 6_666 + "ab", password=" " * 8).status, 303)

    def test_an_oversized_form_is_refused_before_parsing(self):
        db = SqliteDB()
        request = Request("POST", f"{ORIGIN}/notes", "body=" + "x" * 244_100, SAME)
        res = asyncio.run(entry.route(request, db))
        self.assertEqual(res.status, 422)
        self.assertEqual(error_text(res.body), "Keep the note to 20,000 characters or fewer.")

    def test_a_failed_save_is_503_and_logs_no_note_data(self):
        db = SqliteDB(fail=("INSERT INTO notes",))
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            res = create(db, body="BODY-MARK", password="PASS-MARK-1")
        self.assertEqual(res.status, 503)
        self.assertEqual(error_text(res.body), "Something went wrong saving your note. Try again.")
        self.assertIn(">\nBODY-MARK</textarea>", res.body)
        self.assertNotIn("PASS-MARK", res.body)
        self.assertIn("tuck: note save failed: DBError", err.getvalue())
        self.assertNotIn("MARK", err.getvalue())


class Unlock(unittest.TestCase):
    def setUp(self):
        self.db = SqliteDB()
        create(self.db, body="# Plans\n\nMeet at **noon**.")

    def unlock(self, password, code="abc234"):
        return run(self.db, "POST", f"/{code}", {"password": password})

    def test_get_shows_the_password_form_and_counts_nothing(self):
        res = run(self.db, "GET", "/abc234")
        self.assertEqual(res.status, 200)
        self.assertEqual(res.headers["cache-control"], "no-store")
        self.assertIn('<form id="unlock-form"', res.body)
        self.assertIn('action="/abc234" method="post"', res.body)
        self.assertIn('type="password" autocomplete="current-password" autofocus', res.body)
        self.assertNotIn("Plans", res.body)
        self.assertEqual(note(self.db)["views"], 0)

    def test_head_and_case_variants_find_the_note(self):
        self.assertEqual(run(self.db, "HEAD", "/abc234").status, 200)
        self.assertEqual(run(self.db, "HEAD", "/abc234").body, "")
        self.assertEqual(run(self.db, "GET", "/ABC234/").status, 200)
        self.assertEqual(note(self.db)["views"], 0)

    def test_the_right_password_renders_the_note_and_counts_one_view(self):
        res = self.unlock(PASSWORD)
        self.assertEqual(res.status, 200)
        self.assertEqual(res.headers["cache-control"], "no-store")
        self.assertIn('<article id="note" class="note-body">\n'
                      "<h1>Plans</h1>\n<p>Meet at <strong>noon</strong>.</p>\n</article>",
                      res.body)
        self.assertNotIn(PASSWORD, res.body)
        self.assertEqual(note(self.db)["views"], 1)
        self.assertEqual(self.unlock(PASSWORD).status, 200)
        self.assertEqual(note(self.db)["views"], 2)

    def test_a_wrong_password_is_403_and_says_how_many_tries_are_left(self):
        res = self.unlock("wrong password")
        self.assertEqual(res.status, 403)
        self.assertEqual(error_text(res.body),
                         "That password is wrong. 4 tries left before a 60-second wait.")
        self.assertIn('aria-invalid="true"', res.body)
        self.assertNotIn("Plans", res.body)
        self.assertNotIn("wrong password", res.body)
        self.assertEqual((note(self.db)["views"], note(self.db)["failures"]), (0, 1))

    def test_the_password_is_compared_exactly(self):
        for near in [PASSWORD.upper(), PASSWORD + " ", " " + PASSWORD]:
            self.assertEqual(self.unlock(near).status, 403, near)

    def test_five_wrong_passwords_lock_the_note_for_60_seconds(self):
        for left in [4, 3, 2]:
            self.assertIn(f"{left} tries left", error_text(self.unlock("nope-nope").body))
        self.assertEqual(error_text(self.unlock("nope-nope").body),
                         "That password is wrong. 1 try left before a 60-second wait.")
        res = self.unlock("nope-nope")
        self.assertEqual(res.status, 429)
        self.assertEqual(res.headers["retry-after"], "60")
        self.assertEqual(error_text(res.body),
                         "Too many wrong passwords. Try again in 60 seconds.")
        # Even the right password is refused while locked, and nothing counts.
        locked = self.unlock(PASSWORD)
        self.assertEqual(locked.status, 429)
        self.assertNotIn("Plans", locked.body)
        self.assertEqual((note(self.db)["views"], note(self.db)["failures"]), (0, 0))

    def test_the_lock_ends_after_its_window(self):
        for _ in range(5):
            self.unlock("nope-nope")
        self.db.query("UPDATE notes SET locked_until = unixepoch() - 1")
        self.assertEqual(self.unlock(PASSWORD).status, 200)
        self.assertEqual(note(self.db)["views"], 1)

    def test_a_lock_set_after_the_lookup_still_refuses_the_right_password(self):
        # A parallel attempt locked the note between this request's read and
        # its update: the update's own lock check decides.
        real = notes.lookup

        async def stale_then_locked(db, code):
            row = await real(db, code)
            db.query("UPDATE notes SET locked_until = unixepoch() + 30")
            return row

        with mock.patch.object(notes, "lookup", stale_then_locked):
            res = self.unlock(PASSWORD)
        self.assertEqual(res.status, 429)
        self.assertEqual(note(self.db)["views"], 0)

    def test_an_unlock_resets_the_failure_count(self):
        for _ in range(4):
            self.unlock("nope-nope")
        self.assertEqual(self.unlock(PASSWORD).status, 200)
        self.assertEqual(note(self.db)["failures"], 0)
        self.assertIn("4 tries left", error_text(self.unlock("nope-nope").body))

    def test_post_to_a_link_or_an_unknown_code_is_still_405(self):
        run(self.db, "POST", "/links", {"url": "https://example.com/", "alias": "a-link"})
        for path in ["/a-link", "/zzz999"]:
            res = run(self.db, "POST", path, {"password": PASSWORD})
            self.assertEqual(res.status, 405, path)
            self.assertEqual(res.headers["allow"], "GET, HEAD", path)

    def test_a_link_code_still_redirects_and_counts(self):
        run(self.db, "POST", "/links", {"url": "https://example.com/x", "alias": "a-link"})
        res = run(self.db, "GET", "/a-link")
        self.assertEqual((res.status, res.headers["location"]), (302, "https://example.com/x"))
        self.assertEqual(self.db.query("SELECT clicks FROM links")[0]["clicks"], 1)


class CrossSite(unittest.TestCase):
    def test_every_note_post_refuses_a_foreign_origin(self):
        db = SqliteDB()
        create(db)
        for path, fields in [("/notes", {"body": "x", "password": PASSWORD, "alias": "evil"}),
                             ("/notes/preview", {"body": "x"}),
                             ("/abc234", {"password": "nope-nope"})]:
            for headers in [FOREIGN, {"sec-fetch-site": "cross-site"}]:
                res = run(db, "POST", path, fields, headers)
                self.assertEqual(res.status, 403, (path, headers))
                self.assertEqual(res.body, "Cross-site request refused\n")
        self.assertIsNone(note(db, "evil"))
        self.assertEqual(note(db)["failures"], 0)


class Preview(unittest.TestCase):
    def test_preview_renders_a_fragment_and_stores_nothing(self):
        db = SqliteDB()
        res = run(db, "POST", "/notes/preview", {"body": "*hi* <b>x</b>"})
        self.assertEqual(res.status, 200)
        self.assertEqual(res.body, '<div id="note-preview" class="note-body">\n'
                                   "<p><em>hi</em> &lt;b&gt;x&lt;/b&gt;</p>\n</div>\n")
        self.assertEqual(db.query("SELECT count(*) AS n FROM notes")[0]["n"], 0)

    def test_preview_enforces_the_size_limit(self):
        res = run(SqliteDB(), "POST", "/notes/preview", {"body": "x" * 20_001})
        self.assertEqual(res.status, 422)
        self.assertIn("Keep the note to 20,000 characters or fewer.", res.body)
        self.assertNotIn("xxxx", res.body)

    def test_preview_allows_only_post(self):
        res = run(SqliteDB(), "GET", "/notes/preview")
        self.assertEqual((res.status, res.headers["allow"]), (405, "POST"))


class MarkdownSafety(unittest.TestCase):
    ROWS = [
        ("<script>alert(1)</script>", "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n"),
        ("<img src=x onerror=alert(1)>", "<p>&lt;img src=x onerror=alert(1)&gt;</p>\n"),
        ('<a href="https://e.com" onclick="x()">a</a>',
         "<p>&lt;a href=&quot;https://e.com&quot; onclick=&quot;x()&quot;&gt;a&lt;/a&gt;</p>\n"),
        ("[a](javascript:alert(1))", "<p>[a](javascript:alert(1))</p>\n"),
        ("[a](JaVaScRiPt:alert(1))", "<p>[a](JaVaScRiPt:alert(1))</p>\n"),
        ("[a](&#106;avascript:alert(1))", "<p>[a](javascript:alert(1))</p>\n"),
        ("<javascript:alert(1)>", "<p>&lt;javascript:alert(1)&gt;</p>\n"),
        ("[d](data:text/html,<b>x</b>)", "<p>[d](data:text/html,&lt;b&gt;x&lt;/b&gt;)</p>\n"),
        ("<data:text/html,x>", "<p>&lt;data:text/html,x&gt;</p>\n"),
        ("[v](vbscript:x)", "<p>[v](vbscript:x)</p>\n"),
        ("[r](/links)", "<p>[r](/links)</p>\n"),
        ("![i](https://e.com/i.png)", '<p>!<a href="https://e.com/i.png">i</a></p>\n'),
        ("![i](data:image/png;base64,AAAA)", "<p>![i](data:image/png;base64,AAAA)</p>\n"),
        ('[t](https://e.com "a\\" onmouseover=\\"x")',
         '<p><a href="https://e.com" title="a&quot; onmouseover=&quot;x">t</a></p>\n'),
        ("[ok](https://e.com/?a=1&b=2)", '<p><a href="https://e.com/?a=1&amp;b=2">ok</a></p>\n'),
        ("[m](mailto:a@example.com)", '<p><a href="mailto:a@example.com">m</a></p>\n'),
        ("<https://e.com/x>", '<p><a href="https://e.com/x">https://e.com/x</a></p>\n'),
        ("`<b>` and\n\n    <i>", "<p><code>&lt;b&gt;</code> and</p>\n<pre><code>&lt;i&gt;\n"
         "</code></pre>\n"),
    ]

    def test_every_row_renders_exactly(self):
        for source, expected in self.ROWS:
            self.assertEqual(notes.render(source), expected, source)


if __name__ == "__main__":
    unittest.main()
