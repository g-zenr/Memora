from shop.refund import format_refund, refund_amount


def test_refund_capped_at_item_price():
    assert refund_amount(100, 30) == 30


def test_refund_below_cap_uses_total():
    assert refund_amount(20, 50) == 20


def test_refund_never_negative():
    assert refund_amount(100, -5) == 0
    assert refund_amount(0, 10) == 0


def test_format_refund_unchanged():
    assert format_refund(30) == "Refund due: 30"
