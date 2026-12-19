"""The preview line and a row on the deployed preview host: the page shows the
host and the code as separate parts, and every control keeps the full URL."""

import unittest

from long_host_page import page

SHORT = "https://tuck-preview.damiangoodenough1.workers.dev/k3m9q2"


class LongHost(unittest.TestCase):
    def setUp(self):
        self.body = page()

    def test_the_preview_line_isolates_the_host_so_its_slash_stays_last(self):
        self.assertIn(
            '<span class="field-prefix">'
            "<bdi>tuck-preview.damiangoodenough1.workers.dev/</bdi></span>",
            self.body)

    def test_a_row_shows_host_and_code_apart_with_the_scheme_hidden(self):
        self.assertIn(
            '<code data-short-url><span class="visually-hidden">https://</span>'
            '<span class="short-host">'
            "<bdi>tuck-preview.damiangoodenough1.workers.dev/</bdi></span>"
            '<span class="short-code">k3m9q2</span></code>',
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

    def test_the_home_page_carries_one_closed_qr_dialog(self):
        self.assertEqual(self.body.count('<dialog id="qr" class="qr" '
                                         'aria-labelledby="qr-title"'), 1)


if __name__ == "__main__":
    unittest.main()
