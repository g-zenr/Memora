"""Text normalization helpers (synthetic)."""

import re


def slugify(text):
    return text.lower().replace(" ", "-")
