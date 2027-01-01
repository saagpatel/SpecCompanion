import unittest

from wordcount import count_words


class WordCountTests(unittest.TestCase):
    def test_count_words_ignores_extra_spaces(self):
        self.assertEqual(count_words("  one   two  three "), 3)


if __name__ == "__main__":
    unittest.main()
