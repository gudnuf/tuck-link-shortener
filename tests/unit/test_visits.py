"""Coarse click details: visitor classes, hour buckets, privacy, failure
isolation and the stats page. Expected values are literals."""

import asyncio
import contextlib
import io
import re
import sqlite3
import unittest
from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

from unittest import mock

from harness import FakeDB, Request

import entry
import links
import visits

ORIGIN = "https://tuck.test"
ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "migrations/0005_clicks.sql"
NOW = datetime(2026, 12, 18, 14, 59, 59, tzinfo=UTC)

IPHONE = ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 "
          "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")
CHROME_MAC = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")

# (User-Agent, device, browser, bot)
UA_TABLE = [
    (IPHONE, "mobile", "safari", False),
    ("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) "
     "Version/18.0 Mobile/15E148 Safari/604.1", "tablet", "safari", False),
    ("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) "
     "Chrome/131.0.0.0 Mobile Safari/537.36", "mobile", "chrome", False),
    ("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) "
     "Chrome/131.0.0.0 Safari/537.36", "tablet", "chrome", False),
    ("Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) "
     "SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", "mobile", "samsung", False),
    (CHROME_MAC, "desktop", "chrome", False),
    ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) "
     "Version/18.1 Safari/605.1.15", "desktop", "safari", False),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
     "desktop", "firefox", False),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like "
     "Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15", "mobile", "firefox", False),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like "
     "Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1", "mobile", "chrome", False),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
     "Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", "desktop", "edge", False),
    ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
     "Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0", "desktop", "opera", False),
    ("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
     "desktop", "other", True),
    ("Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "desktop", "other", True),
    ("facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
     "desktop", "other", True),
    ("curl/8.7.1", "desktop", "other", True),
    ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
     "HeadlessChrome/131.0.0.0 Safari/537.36", "desktop", "chrome", True),
    ("", "desktop", "other", True),
]


def run(coro):
    return asyncio.run(coro)


def visit_request(ua=IPHONE, referrer="https://news.example.com/item?id=42", cf=None, **extra):
    headers = {"user-agent": ua, **extra}
    if referrer is not None:
        headers["referer"] = referrer
    return Request("GET", f"{ORIGIN}/abc234", headers=headers,
                   cf=SimpleNamespace(country="DE") if cf is None else cf)


class UserAgents(unittest.TestCase):
    def test_each_user_agent_maps_to_its_device_browser_and_bot_flag(self):
        for ua, device, browser, bot in UA_TABLE:
            self.assertEqual(visits.classify(ua), (device, browser, bot), ua)

    def test_a_verified_bot_is_a_bot_and_the_score_is_ignored(self):
        managed = [
            (SimpleNamespace(verifiedBot=True, score=99), True),
            (SimpleNamespace(verifiedBot=False, score=1), False),
            (SimpleNamespace(score=1), False),
        ]
        for bm, bot in managed:
            cf = SimpleNamespace(country="US", botManagement=bm)
            self.assertEqual(visits.visit(visit_request(CHROME_MAC, cf=cf), NOW)[4], int(bot))


class Buckets(unittest.TestCase):
    def test_the_hour_is_utc_and_truncated(self):
        self.assertEqual(visits.hour_bucket(NOW), "2026-12-18T14")
        pst = timezone(timedelta(hours=-8))
        self.assertEqual(visits.hour_bucket(datetime(2026, 12, 17, 23, 5, tzinfo=pst)),
                         "2026-12-18T07")

    def test_the_country_is_a_two_letter_code_or_empty(self):
        cases = [("US", "US"), ("T1", "T1"), ("XX", ""), ("USA", ""), ("us", ""), (None, ""),
                 (7, "")]
        for value, expected in cases:
            self.assertEqual(visits.country(SimpleNamespace(country=value)), expected, value)
        self.assertEqual(visits.country(None), "")
        self.assertEqual(visits.country(SimpleNamespace()), "")

    def test_only_the_referrer_host_is_kept(self):
        cases = [
            ("https://news.example.com/item?id=42", "news.example.com"),
            ("https://WWW.Example.com:8443/path#frag", "www.example.com"),
            ("https://user:pw@evil.example/", "evil.example"),
            ("android-app://com.slack/", ""),
            ("not a url", ""),
            ("https://exa mple.com/", ""),
            ("", ""),
            (None, ""),
        ]
        for value, expected in cases:
            self.assertEqual(visits.referrer_host(value), expected, value)

    def test_a_visit_is_its_bucket_key(self):
        self.assertEqual(visits.visit(visit_request(), NOW),
                         ("2026-12-18T14", "DE", "mobile", "safari", 0, "news.example.com"))
        self.assertEqual(visits.visit(visit_request(referrer=None, cf=SimpleNamespace()), NOW),
                         ("2026-12-18T14", "", "mobile", "safari", 0, ""))


class Privacy(unittest.TestCase):
    FORBIDDEN = {"ip", "ip_address", "user_agent", "ua", "referrer", "referer", "url", "city",
                 "region", "asn", "latitude", "longitude", "postal_code", "timezone"}

    def test_the_visits_table_has_only_coarse_columns(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript(MIGRATION.read_text())
        columns = [row[1] for row in db.execute("PRAGMA table_info(visits)")]
        self.assertEqual(columns, ["code", "hour", "country", "device", "browser", "bot",
                                   "referrer_host", "count"])
        self.assertFalse(self.FORBIDDEN & set(columns))

    def test_the_upsert_counts_into_one_row_per_key(self):
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript(MIGRATION.read_text())
        key = ("abc234", "2026-12-18T14", "DE", "mobile", "safari", 0, "news.example.com")
        for _ in range(3):
            db.execute(visits.UPSERT, key)
        db.execute(visits.UPSERT, (*key[:-1], ""))
        rows = db.execute("SELECT referrer_host, count FROM visits ORDER BY count").fetchall()
        self.assertEqual(rows, [("", 1), ("news.example.com", 3)])

    def test_only_the_classes_are_written(self):
        cf = SimpleNamespace(country="DE", city="Berlin", region="Berlin", asn=64500,
                             latitude="52.52", longitude="13.40", postalCode="10115",
                             timezone="Europe/Berlin")
        request = visit_request(cf=cf, **{"cf-connecting-ip": "203.0.113.9",
                                          "x-forwarded-for": "203.0.113.9"})
        db = FakeDB()
        run(visits.record(db, "abc234", request, NOW))
        self.assertEqual(db.bound, [("visit", ("abc234", "2026-12-18T14", "DE", "mobile",
                                               "safari", 0, "news.example.com"))])
        written = " ".join(map(str, db.bound[0][1]))
        for secret in ["203.0.113.9", "iPhone OS", "item?id=42", "Berlin", "64500", "52.52",
                       "10115"]:
            self.assertNotIn(secret, written)


class Isolation(unittest.TestCase):
    """A click-detail failure never turns a redirect into an error."""

    def setUp(self):
        self.db = FakeDB()
        self.db.rows.append({"id": 1, "code": "abc234", "url": "https://example.com/x",
                             "clicks": 0})
        self.deferred = []

    def redirect(self, method="GET", defer=None):
        request = Request(method, f"{ORIGIN}/abc234", headers={"user-agent": IPHONE})
        return run(entry.route(request, self.db, defer or self.deferred.append))

    def test_the_redirect_answers_before_the_details_are_written(self):
        res = self.redirect()
        self.assertEqual((res.status, res.headers["location"]), (302, "https://example.com/x"))
        self.assertEqual(res.headers["cache-control"], "no-store")
        self.assertEqual(self.db.ran, ["redirect"])
        self.assertEqual(len(self.deferred), 1)
        run(self.deferred[0])
        self.assertEqual(self.db.ran, ["redirect", "visit"])

    def test_a_failed_write_is_logged_and_raises_nothing(self):
        self.db.fail = {"visit"}
        res = self.redirect()
        self.assertEqual(res.status, 302)
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            run(self.deferred[0])
        self.assertIn("tuck: click details failed: DBError", err.getvalue())

    def test_a_request_that_breaks_classification_still_redirects(self):
        class Exploding:
            def __getattr__(self, name):
                raise ValueError(name)

        request = Request("GET", f"{ORIGIN}/abc234", headers={"user-agent": IPHONE},
                          cf=Exploding())
        res = run(entry.route(request, self.db, self.deferred.append))
        self.assertEqual(res.status, 302)
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            run(self.deferred[0])
        self.assertIn("tuck: click details failed: ValueError", err.getvalue())
        self.assertEqual(self.db.visits, {})

    def test_a_failure_to_schedule_still_redirects(self):
        def broken(work):
            work.close()
            raise RuntimeError("no waitUntil")

        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            res = self.redirect(defer=broken)
        self.assertEqual(res.status, 302)
        self.assertIn("tuck: click details failed: RuntimeError", err.getvalue())

    def test_head_and_unknown_codes_record_nothing(self):
        self.assertEqual(self.redirect("HEAD").status, 302)
        request = Request("GET", f"{ORIGIN}/nope42", headers={"user-agent": IPHONE})
        self.assertEqual(run(entry.route(request, self.db, self.deferred.append)).status, 404)
        self.assertEqual(self.deferred, [])


class StatsPage(unittest.TestCase):
    def setUp(self):
        self.db = FakeDB()
        self.db.rows.append({"id": 1, "code": "abc234", "url": "https://example.com/x",
                             "clicks": 9})
        add = self.db.visits.__setitem__
        add(("abc234", "2026-12-18T14", "DE", "mobile", "safari", 0, "news.example.com"), 3)
        add(("abc234", "2026-12-18T09", "US", "desktop", "chrome", 0, ""), 2)
        add(("abc234", "2026-12-10T01", "DE", "desktop", "other", 1, ""), 1)
        # Before the 14-day window, and another link: neither is shown.
        add(("abc234", "2026-12-04T23", "FR", "tablet", "firefox", 0, "old.example"), 5)
        add(("zzz999", "2026-12-18T14", "JP", "mobile", "chrome", 0, "other.example"), 4)
        clock = mock.patch.object(visits, "utc_now", return_value=NOW)
        clock.start()
        self.addCleanup(clock.stop)

    def get(self, path, method="GET"):
        request = Request(method, f"{ORIGIN}{path}")
        return run(entry.route(request, self.db, lambda work: work.close()))

    def test_the_summary_covers_the_last_14_days(self):
        summary = run(visits.summary(self.db, "abc234", date(2026, 12, 18)))
        self.assertEqual(self.db.bound[-1], ("stats", ("abc234", "2026-12-05")))
        self.assertEqual(summary["total"], 6)
        self.assertEqual(summary["bots"], 1)
        self.assertEqual(summary["countries"], [("DE", 4), ("US", 2)])
        self.assertEqual(summary["devices"], [("desktop", 3), ("mobile", 3)])
        self.assertEqual(summary["browsers"], [("safari", 3), ("chrome", 2), ("other", 1)])
        self.assertEqual(summary["referrers"], [("news.example.com", 3), ("", 3)])
        self.assertEqual(len(summary["days"]), 14)
        self.assertEqual(summary["days"][0], ("2026-12-05", 0))
        self.assertEqual(summary["days"][5], ("2026-12-10", 1))
        self.assertEqual(summary["days"][-1], ("2026-12-18", 5))

    def test_the_page_shows_each_group_with_labels(self):
        res = self.get("/abc234/stats")
        self.assertEqual(res.status, 200)
        self.assertEqual(res.headers["cache-control"], "no-store")
        body = res.body
        self.assertIn('<h1 class="stats-title">tuck.test/abc234</h1>', body)
        self.assertIn('<span class="link-url" title="https://example.com/x">'
                      'https://example.com/x</span>', body)
        for label, count in [("DE", 4), ("Mobile", 3), ("Safari", 3), ("Other", 1),
                             ("news.example.com", 3), ("Direct", 3)]:
            self.assertRegex(body, rf'<span class="bar-label">{label}</span>'
                                   rf'<span class="bar-count">{count}</span>', label)
        self.assertIn("9 clicks in all. 6 in the last 14 days, 1 of them from bots.", body)
        self.assertNotIn("FR", body)
        self.assertNotIn("other.example", body)
        self.assertEqual(body.count('<li class="bar"'), 2 + 2 + 3 + 2)
        # Fourteen day bars, each named by its date and count; only the first
        # and last dates are visible, and UTC is said once.
        self.assertIn('<h2 class="stats-heading">Last 14 days, UTC</h2>', body)
        days = re.findall(r'<li class="day" style="--share: (\d+)%">'
                          r'<span class="visually-hidden">([^<]*)</span></li>', body)
        self.assertEqual(len(days), 14)
        self.assertEqual(days[0], ("0", "Dec 5: 0 clicks"))
        self.assertEqual(days[5], ("20", "Dec 10: 1 click"))
        self.assertEqual(days[-1], ("100", "Dec 18: 5 clicks"))
        self.assertIn('<p class="days-range" aria-hidden="true"><span>Dec 5</span>'
                      '<span>Dec 18</span></p>', body)
        self.assertEqual(body.count("UTC"), 1)
        # The only inline style is the bar length.
        styles = re.findall(r'style="([^"]*)"', body)
        self.assertEqual(len(styles), 23)
        for style in styles:
            self.assertRegex(style, r"\A--share: \d+%\Z")

    def test_a_link_with_no_recent_clicks_says_so(self):
        self.db.visits.clear()
        body = self.get("/abc234/stats").body
        self.assertIn('<p class="stats-empty">No clicks in the last 14 days.</p>', body)
        self.assertNotIn('class="bar"', body)

    def test_unknown_codes_and_other_paths_are_404_without_a_stats_read(self):
        reserved = [f"/{word}/stats" for word in sorted(links.RESERVED)]
        for path in ["/nope42/stats", "/abc234/stats/", "/abc234/more", *reserved]:
            self.assertEqual(self.get(path).status, 404, path)
        self.assertNotIn("stats", self.db.ran)

    def test_head_is_allowed_and_post_is_not(self):
        res = self.get("/abc234/stats", "HEAD")
        self.assertEqual((res.status, res.body), (200, ""))
        res = self.get("/abc234/stats", "POST")
        self.assertEqual((res.status, res.headers["allow"]), (405, "GET, HEAD"))

    def test_each_row_links_its_count_to_the_stats_page(self):
        body = self.get("/").body
        self.assertIn('<a class="stats-link" href="/abc234/stats"><span data-count>9</span>'
                      '<span class="visually-hidden"> clicks, view stats</span></a>', body)


if __name__ == "__main__":
    unittest.main()
