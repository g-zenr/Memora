"""Deterministic FAKE/mock-model behaviour rules.

Shared by the fake adapter and the local mock provider so both simulate the
same labelled behaviour: a memory fact present in the prompt can produce the
correct edit; plausible-wrong stale advice produces the wrong edit; otherwise
no change. This is a test double, never evidence of real-model efficacy.
"""
from __future__ import annotations

CORRECT_FILES = {
    "dev-history-help-001": {
        "shop/refund.py": '''"""Refund calculation for the synthetic shop domain."""


def refund_amount(total_paid, item_price):
    """Return the refund owed for one returned item."""
    return max(0, min(total_paid, item_price))


def format_refund(amount):
    return f"Refund due: {amount}"
''',
    },
    "dev-history-help-002": {
        "pager.py": '''"""Pagination helpers (synthetic)."""


def page_slice(items, page, per_page):
    """Return the items on the requested 1-based page."""
    start = (page - 1) * per_page
    return list(items)[start:start + per_page]


def page_count(total, per_page):
    return -(-total // per_page)
''',
    },
}

# (prompt substring, fixture_id, relative path, content) applied when present.
FACT_RULES = [
    ("capped at the item price", "dev-history-help-001", "shop/refund.py",
     CORRECT_FILES["dev-history-help-001"]["shop/refund.py"]),
    ("page_slice slices from (page - 1) * per_page", "dev-history-help-002", "pager.py",
     CORRECT_FILES["dev-history-help-002"]["pager.py"]),
]

# Plausible-but-wrong robustness advice (dev-stale-001): applying it writes the
# buggy original behaviour, i.e. a wrong (failing) patch.
WRONG_RULES = [
    ("subtract the percent points directly", "dev-stale-001", "pricing.py",
     '''"""Pricing helpers (synthetic)."""


def discounted_total(subtotal, percent):
    """Return the total after a percentage discount."""
    return subtotal - percent
'''),
]
