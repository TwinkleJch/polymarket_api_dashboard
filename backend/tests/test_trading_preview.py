"""下单预览的参数校验和盘口估算。不访问外网，也不签名。"""

import unittest

from app.trading import OrderRejected, check_book, estimate_fill, parse_draft, worth_redeeming


TOKEN = "1" * 20
CONDITION = "0x" + "ab" * 32


def draft(**extra):
    base = {
        "tokenId": TOKEN,
        "conditionId": CONDITION,
        "side": "SELL",
        "kind": "market",
        "price": 0.99,
        "quantity": 72.79,
        "timeInForce": "FAK",
        "postOnly": False,
    }
    base.update(extra)
    return base


def book():
    return {
        "bids": [{"price": 0.912, "size": 40}, {"price": 0.9, "size": 100}],
        "asks": [{"price": 0.915, "size": 25}],
        "bestBid": 0.912,
        "bestAsk": 0.915,
        "tickSize": 0.001,
        "minOrderSize": 5,
    }


class ParseDraftTest(unittest.TestCase):
    def test_market_sell_keeps_the_fields_the_dialog_shows(self):
        parsed = parse_draft(draft())
        self.assertEqual(parsed["side"], "SELL")
        self.assertEqual(parsed["quantity"], 72.79)
        self.assertEqual(parsed["price"], 0.99)
        self.assertEqual(parsed["timeInForce"], "FAK")

    def test_rejects_a_price_of_one(self):
        with self.assertRaises(OrderRejected):
            parse_draft(draft(price=1))

    def test_rejects_more_than_two_share_decimals(self):
        with self.assertRaises(OrderRejected):
            parse_draft(draft(quantity=72.791))

    def test_market_buy_allows_six_spend_decimals(self):
        parsed = parse_draft(
            draft(side="BUY", kind="market", quantity=1.123456, timeInForce="FAK")
        )
        self.assertEqual(parsed["quantity"], 1.123456)


def position(condition, price, status="REDEEMABLE"):
    return {"conditionId": condition, "currentPrice": price, "status": status}


class RedeemTest(unittest.TestCase):
    def test_keeps_only_settled_markets_still_worth_something(self):
        rows = [
            position("0xwin", 1),
            position("0xzero", 0),
            position("0xzero", 0),
            position("0xopen", 0.6, status="OPEN"),
        ]
        self.assertEqual(worth_redeeming(rows), ["0xwin"])

    def test_a_worthless_side_does_not_hide_its_winning_market(self):
        rows = [position("0xmixed", 0), position("0xmixed", 1)]
        self.assertEqual(worth_redeeming(rows), ["0xmixed"])

    def test_lists_each_market_once(self):
        rows = [position("0xboth", 1), position("0xboth", 0.5)]
        self.assertEqual(worth_redeeming(rows), ["0xboth"])


class EstimateTest(unittest.TestCase):
    def test_sell_fills_only_bids_at_or_above_the_floor(self):
        estimate = estimate_fill(draft(quantity=50, price=0.91), book())
        self.assertEqual(estimate["shares"], 40)
        self.assertAlmostEqual(estimate["notional"], 36.48)
        self.assertEqual(estimate["remaining"], 10)

    def test_sell_below_every_bid_fills_nothing(self):
        estimate = estimate_fill(draft(quantity=10, price=0.95), book())
        self.assertEqual(estimate["shares"], 0)

    def test_price_off_the_tick_is_rejected(self):
        with self.assertRaises(OrderRejected):
            check_book(draft(kind="limit", price=0.9125, timeInForce="GTC"), book())

    def test_post_only_that_crosses_the_book_is_rejected(self):
        with self.assertRaises(OrderRejected):
            check_book(
                draft(kind="limit", side="SELL", price=0.9, postOnly=True, timeInForce="GTC"),
                book(),
            )


if __name__ == "__main__":
    unittest.main()
