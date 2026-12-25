from initials import initials


def test_initials_ignore_extra_spaces():
    assert initials("  amber   fox  ") == "AF"
