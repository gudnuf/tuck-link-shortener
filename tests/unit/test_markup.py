"""Escape-by-default HTML: a value never becomes markup or leaves its attribute."""

import unittest

import harness  # noqa: F401  puts src/ on the import path

from markup import h


class Escaping(unittest.TestCase):
    def test_a_value_cannot_leave_its_double_quoted_attribute(self):
        self.assertEqual(h('<a title="{t}">', t='" onclick="x'),
                         '<a title="&quot; onclick=&quot;x">')


if __name__ == "__main__":
    unittest.main()
