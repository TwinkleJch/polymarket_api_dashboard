import unittest
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright


DIST = Path(__file__).resolve().parents[1] / "dist"


def trade(timestamp, **fields):
    return {"type": "TRADE", "timestamp": timestamp, "conditionId": "condition", "outcome": "Yes", **fields}


def is_activity(request_or_response):
    return urlsplit(request_or_response.url).path == "/api/activity"


@contextmanager
def detail_page(respond_activity):
    market = {
        "id": "market", "conditionId": "condition", "acceptingOrders": True,
        "clobTokenIds": ["yes"], "outcomes": ["Yes"], "outcomePrices": ["0.5"],
    }
    trading = {"connected": True, "enabled": True, "configured": True}
    responses = {
        "/api/config": {},
        "/api/event": {"id": "event", "slug": "event", "title": "Event", "markets": [market]},
        "/api/trading/status": trading,
        "/api/trading/connect": trading,
        "/api/trading/orders": [],
        "/api/trading/confirm": {"ok": True, "orderId": "order", "status": "matched"},
        "/api/positions": {"open": [], "redeemable": []},
        "/api/book": {"bids": [], "asks": [], "tickSize": 0.01},
        "/api/comments": {"comments": []},
        "/api/history": [],
    }
    assets = {"/" + p.relative_to(DIST).as_posix(): p for p in DIST.rglob("*") if p.is_file()}
    assets["/"] = DIST / "index.html"

    def respond(route):
        url = urlsplit(route.request.url)
        if url.hostname != "terminal.test":
            route.abort()
        elif is_activity(route.request):
            respond_activity(route)
        elif url.path == "/api/trading/preview":
            route.fulfill(json={
                "id": "preview", "draft": route.request.post_data_json,
                "outcome": "Yes", "estimate": {"shares": 10},
            })
        elif url.path in responses:
            route.fulfill(json=responses[url.path])
        elif url.path in assets:
            route.fulfill(path=assets[url.path])
        else:
            route.fulfill(status=404)

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page(service_workers="block")
        page.set_default_timeout(5_000)
        page.route("**/*", respond)
        page.route_web_socket("**/*", lambda ws: None)
        page.clock.install()
        page.goto("http://terminal.test/#event/event")
        try:
            yield page
        finally:
            browser.close()


class MarketActivityTest(unittest.TestCase):
    def test_fill_appears_after_submission_refreshes_have_finished(self):
        activity = []
        with detail_page(lambda route: route.fulfill(json={"data": activity})) as page:
            page.locator("#order-quantity").fill("5")
            page.get_by_role("button", name="预览买入订单").click()
            page.get_by_role("dialog").get_by_role("button", name="确认买入 Yes").click()
            expect(page.get_by_role("dialog")).to_have_count(0)
            with page.expect_response(is_activity):
                page.clock.fast_forward(4_500)
            page.clock.fast_forward(60_000)
            page.wait_for_load_state("networkidle")
            expect(page.get_by_text("这个市场暂无账户活动")).to_be_visible()

            # 模拟交易所稍后才收录成交，中间不手动刷新页面。
            activity.extend([trade(101, conditionId="another-market", outcome="Other"), trade(100)])
            page.clock.fast_forward(10_000)
            rows = page.get_by_role("row").filter(has=page.get_by_role("cell", name="TRADE", exact=True))
            expect(rows).to_have_count(1, timeout=2_000)
            expect(rows).not_to_contain_text("Other")

    def test_slow_refresh_and_navigation_preserve_activity_pagination(self):
        cursors = []
        pending = []

        def respond_activity(route):
            cursor = parse_qs(urlsplit(route.request.url).query).get("cursor", [None])[0]
            cursors.append(cursor)
            if len(cursors) == 1:
                route.fulfill(json={"data": [trade(1)], "hasMore": True, "nextCursor": "old"})
            elif cursor:
                route.fulfill(json={"data": [trade(2, title="Older fill")], "hasMore": False})
            else:
                pending.append(route)

        with detail_page(respond_activity) as page:
            expect(page.get_by_role("cell", name="TRADE", exact=True)).to_be_visible()
            page.evaluate("Object.defineProperty(document, 'hidden', {value: true, configurable: true})")
            page.clock.fast_forward(30_000)
            page.wait_for_load_state("networkidle")
            self.assertEqual(cursors, [None])

            page.evaluate("delete document.hidden")
            with page.expect_request(is_activity):
                page.clock.fast_forward(10_000)
            page.clock.fast_forward(10_000)
            page.get_by_role("link", name="持仓与挂单").click()
            page.get_by_role("button", name="下一页").click()
            self.assertEqual(cursors, [None, None])

            # 详情页发起的请求此时才完成。账户页应使用它返回的新游标翻页。
            pending[0].fulfill(json={
                "data": [trade(100 - i) for i in range(20)], "hasMore": True, "nextCursor": "next",
            })
            older = page.get_by_role("cell", name="Older fill")
            expect(older).to_be_visible()
            page.clock.fast_forward(30_000)
            page.wait_for_load_state("networkidle")
            expect(older).to_be_visible()
            self.assertEqual(cursors, [None, None, "next"])


if __name__ == "__main__":
    unittest.main()
