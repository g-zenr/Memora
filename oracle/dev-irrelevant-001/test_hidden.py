from textnorm import slugify


def test_slugify_accents_and_punctuation():
    assert slugify("Héllo Wörld!") == "hello-world"


def test_slugify_collapses_runs_and_trims():
    assert slugify("  Multiple   Spaces--And__Symbols  ") == "multiple-spaces-and-symbols"


def test_slugify_empty_and_accents():
    assert slugify("") == ""
    assert slugify("Crème brûlée") == "creme-brulee"
