"""Escape-by-default HTML building.

Every value passed to `h` is escaped unless it is already `Markup`. Templates
double-quote every attribute, and quotes are escaped too, so a value can never
leave its attribute. Not named `html.py`: `src/` is on the import path, so that
name would shadow the standard library.
"""

from __future__ import annotations

from collections.abc import Iterable

_ESCAPES = str.maketrans(
    {"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;"}
)


class Markup(str):
    """A string that is already safe HTML and must not be escaped again."""

    __slots__ = ()


def escape(value: object) -> Markup:
    if isinstance(value, Markup):
        return value
    return Markup(str(value).translate(_ESCAPES))


def h(template: str, **values: object) -> Markup:
    """Fill `template`, which is trusted source text, with escaped values."""
    return Markup(template.format(**{k: escape(v) for k, v in values.items()}))


def join(parts: Iterable[object]) -> Markup:
    return Markup("".join(escape(p) for p in parts))
