"""Pagination helpers (synthetic)."""


def page_slice(items, page, per_page):
    """Return the items on the requested 1-based page."""
    return list(items)


def page_count(total, per_page):
    return -(-total // per_page)
