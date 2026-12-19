"""The preview line and a row on the deployed preview host: the markup lets
tuck.css cut the host from its start, and every control keeps the full URL."""

import unittest

from long_host_page import page

SHORT = "https://tuck-preview.example-account42.workers.dev/k3m9q2"


class LongHost(unittest.TestCase):
    def setUp(self):
        self.body = page()

    def test_the_preview_line_isolates_the_host_so_its_slash_stays_last(self):
        self.assertIn(
            '<span class="field-prefix">'
            "<bdi>tuck-preview.example-account42.workers.dev/</bdi></span>",
            self.body)

    def test_a_row_isolates_host_and_code_after_a_scheme_of_its_own(self):
        self.assertIn(
            '<code data-short-url><span class="short-scheme">https://</span>'
            "<bdi>tuck-preview.example-account42.workers.dev/k3m9q2</bdi></code>",
            self.body)

    def test_the_link_and_every_action_keep_the_full_url(self):
        for attr in (
            f'href="{SHORT}"',
            f'aria-label="{SHORT} (opens in a new tab)"',
            f'data-copy="{SHORT}" aria-label="Copy {SHORT}" title="Copy"',
            f'data-share="{SHORT}" aria-label="Share {SHORT}" title="Share"',
            f'data-qr="{SHORT}" aria-label="QR code for {SHORT}" title="QR code"',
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
        self.assertIn('<tr id="link-2" class="link" role="row" data-long-code ', self.body)
        self.assertIn('<tr id="link-1" class="link" role="row" style=', self.body)

    def test_the_home_page_carries_one_closed_qr_dialog(self):
        self.assertEqual(self.body.count('<dialog id="qr" class="qr" '
                                         'aria-labelledby="qr-title"'), 1)


if __name__ == "__main__":
    unittest.main()
