from pricing import discounted_total


def test_discount_is_percentage():
    assert discounted_total(200, 25) == 150


def test_discount_zero_and_full():
    assert discounted_total(100, 0) == 100
    assert discounted_total(80, 100) == 0


def test_discount_ten_percent():
    assert discounted_total(50, 10) == 45
