"""Escape-by-default HTML building.

Every value interpolated with `h` is escaped unless it is already `Markup`.
Attribute values must always be double-quoted in the template; quotes are
escaped too, so a value can never leave its attribute.

This module is named `html` and lives on the Worker's import path, so it
shadows the standard library's `html`. It must not import `html` itself.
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
    """Return `value` as safe HTML. `Markup` passes through unchanged."""
    if isinstance(value, Markup):
        return value
    return Markup(str(value).translate(_ESCAPES))


def h(template: str, *args: object, **kwargs: object) -> Markup:
    """Format `template` (trusted, written in source) with escaped values.

    >>> h('<a href="{}">{}</a>', "/x?a=1&b=2", "<b>")
    '<a href="/x?a=1&amp;b=2">&lt;b&gt;</a>'
    """
    return Markup(
        template.format(
            *(escape(a) for a in args),
            **{k: escape(v) for k, v in kwargs.items()},
        )
    )


def join(parts: Iterable[object], sep: str = "") -> Markup:
    """Concatenate fragments; any part that is not `Markup` is escaped."""
    return Markup(sep.join(escape(p) for p in parts))
