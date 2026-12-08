"""系列事件的裁剪。不访问外网。"""

import unittest

from app.normalize import series_event


def event(**extra):
    base = {
        "id": 34044,
        "slug": "will-china-invade-taiwan-before-2027",
        "title": "Will China invade Taiwan before 2027?",
        "endDate": "2027-01-01T04:59:00Z",
        "closed": False,
    }
    base.update(extra)
    return base


class SeriesEventTest(unittest.TestCase):
    def test_reads_the_first_price_from_a_json_string(self):
        row = series_event(event(markets=[{"outcomePrices": '["0.023", "0.977"]'}]))
        self.assertEqual(row["id"], "34044")
        self.assertAlmostEqual(row["price"], 0.023)
        self.assertFalse(row["closed"])

    def test_accepts_a_plain_list_of_prices(self):
        row = series_event(event(markets=[{"outcomePrices": ["0.5", "0.5"]}]))
        self.assertAlmostEqual(row["price"], 0.5)

    def test_closed_event_without_markets_still_has_a_date(self):
        row = series_event(event(id=17413, closed=True, endDate="2025-12-31T12:00:00Z"))
        self.assertTrue(row["closed"])
        self.assertEqual(row["endDate"], "2025-12-31T12:00:00Z")
        self.assertIsNone(row["price"])

    def test_broken_prices_do_not_break_the_tab(self):
        row = series_event(event(markets=[{"outcomePrices": "not json"}]))
        self.assertIsNone(row["price"])


if __name__ == "__main__":
    unittest.main()
