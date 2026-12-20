"""The alias prefix and a row on the deployed preview host: the markup lets
tuck.css cut the host from its start, and every control keeps the full URL."""

import unittest

from long_host_page import page

import views

SHORT = "https://tuck-preview.example-account42.workers.dev/k3m9q2"


class LongHost(unittest.TestCase):
    def setUp(self):
        self.body = page()

    def test_the_alias_prefix_isolates_the_host_so_its_slash_stays_last(self):
        self.assertIn(
            '<span class="field-prefix">'
            "<bdi>tuck-preview.example-account42.workers.dev/</bdi></span>",
            self.body)

    def test_a_row_isolates_host_and_code_after_a_scheme_of_its_own(self):
        self.assertIn(
            '<code data-short-url><span class="short-scheme">https://</span>'
            "<bdi>tuck-preview.example-account42.workers.dev/k3m9q2</bdi></code>",
            self.body)

    def test_a_row_links_to_its_ticket_and_nowhere_else(self):
        self.assertIn('<a class="short" href="/links/k3m9q2" aria-label=', self.body)
        self.assertNotIn(f'href="{SHORT}"', self.body)
        self.assertNotIn('href="https://example.com', self.body)
        for gone in ("data-share", "data-qr", "<dialog"):
            self.assertNotIn(gone, self.body)

    def test_the_link_and_every_action_keep_the_full_url(self):
        for attr in (
            f'aria-label="Details for {SHORT}"',
            f'data-copy="{SHORT}" aria-label="Copy {SHORT}" title="Copy"',
        ):
            self.assertIn(attr, self.body)

    def test_the_count_is_an_icon_and_a_number_named_clicks(self):
        self.assertIn(
            '<td class="link-count" role="cell" title="Clicks">'
            '<svg class="icon" aria-hidden="true" focusable="false" viewBox="0 0 16 16">'
            '<path d="M3 2.5l3.6 10 1.7-4.2 4.2-1.7z M9 9l4 4" fill="none" '
            'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" '
            'stroke-linejoin="round"/></svg>'
            '<span class="visually-hidden">Clicks </span><span data-count>3</span></td>',
            self.body)

    def test_only_a_row_with_a_code_over_28_characters_is_marked_long(self):
        self.assertIn('<tr id="link-2" class="link" role="row" data-long-code>', self.body)
        self.assertIn('<tr id="link-1" class="link" role="row">', self.body)


class Shell(unittest.TestCase):
    def test_the_footer_is_the_theme_toggle_then_the_github_mark(self):
        body = views.page(views.Markup("<main></main>\n"), None)
        self.assertIn('<footer class="site-footer"><button id="theme-toggle" ', body)
        self.assertIn('</svg></button><a class="source-link" '
                      'href="https://github.com/gudnuf/tuck-link-shortener" '
                      'aria-label="Source on GitHub" title="Source on GitHub">'
                      '<svg class="github-mark" aria-hidden="true" focusable="false" '
                      'viewBox="0 0 16 16"><path fill="currentColor" d="M8 0c4.42', body)
        self.assertNotIn(">Source on GitHub<", body)
        self.assertNotIn("About", body)


if __name__ == "__main__":
    unittest.main()
