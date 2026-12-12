from pager import page_count, page_slice


def test_second_page_slice():
    assert page_slice(list(range(10)), 2, 3) == [3, 4, 5]


def test_first_page_and_last_partial():
    assert page_slice(list(range(10)), 1, 3) == [0, 1, 2]
    assert page_slice(list(range(10)), 4, 3) == [9]


def test_page_beyond_end_empty():
    assert page_slice([1, 2], 5, 3) == []


def test_page_count_unchanged():
    assert page_count(10, 3) == 4
    assert page_count(9, 3) == 3
