"""上游字段有 snake_case 和 camelCase 两套，统一成前端用的 camelCase。"""

import json
from typing import Any


def pick(raw: dict[str, Any], *keys: str) -> Any:
    for key in keys:
        value = raw.get(key)
        if value is not None and value != "":
            return value
    return None


def num(raw: dict[str, Any], *keys: str) -> float:
    value = pick(raw, *keys)
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def position(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        "wallet": pick(raw, "proxy_wallet", "proxyWallet", "user") or "",
        "conditionId": pick(raw, "condition_id", "conditionId") or "",
        "tokenId": pick(raw, "token_id", "tokenId", "asset") or "",
        "title": pick(raw, "title") or "",
        "slug": pick(raw, "slug") or "",
        "eventSlug": pick(raw, "event_slug", "eventSlug"),
        "outcome": pick(raw, "outcome") or "",
        "outcomeIndex": num(raw, "outcome_index", "outcomeIndex"),
        "size": num(raw, "current_size", "size"),
        "avgPrice": num(raw, "avg_price", "avgPrice"),
        "currentPrice": num(raw, "current_price", "curPrice"),
        "currentValue": num(raw, "current_value", "currentValue"),
        "initialValue": num(raw, "entry_cost_usdc", "initialValue"),
        "totalCost": num(raw, "total_cost_usdc", "totalCost"),
        "entryFees": num(raw, "entry_fees_usdc", "entryFeesUsdc"),
        "realizedPnl": num(raw, "realized_pnl", "realizedPnl"),
        "unrealizedPnl": num(raw, "unrealized_pnl", "cashPnl"),
        "totalPnl": num(raw, "total_pnl", "totalPnl"),
        "percentPnl": num(raw, "percent_pnl", "percentPnl"),
        "redeemable": raw.get("redeemable") is True,
        "status": pick(raw, "status"),
        "endDate": pick(raw, "end_date", "endDate"),
        "icon": pick(raw, "icon"),
    }


def activity(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        "wallet": pick(raw, "proxy_wallet", "proxyWallet", "user") or "",
        "timestamp": num(raw, "timestamp"),
        "type": pick(raw, "type") or "",
        "conditionId": pick(raw, "condition_id", "conditionId"),
        "tokenId": pick(raw, "token_id", "tokenId", "asset"),
        "title": pick(raw, "title"),
        "slug": pick(raw, "slug"),
        "eventSlug": pick(raw, "event_slug", "eventSlug"),
        "outcome": pick(raw, "outcome"),
        "side": pick(raw, "side"),
        "size": num(raw, "size"),
        "usdcSize": num(raw, "usdc_size", "usdcSize"),
        "price": num(raw, "price"),
        "transactionHash": pick(raw, "transaction_hash", "transactionHash"),
    }


def _level(raw: dict[str, Any]) -> dict[str, float]:
    return {"price": num(raw, "price"), "size": num(raw, "size")}


def book(raw: dict[str, Any]) -> dict[str, Any]:
    """订单簿转成前端用的 camelCase，价格和数量转成数字。

    上游给的是下划线字段和字符串数字，前端按数字做加减和排序。
    """
    bids = [_level(row) for row in raw.get("bids") or [] if isinstance(row, dict)]
    asks = [_level(row) for row in raw.get("asks") or [] if isinstance(row, dict)]
    bids.sort(key=lambda row: row["price"], reverse=True)
    asks.sort(key=lambda row: row["price"])
    best_bid = bids[0]["price"] if bids else None
    best_ask = asks[0]["price"] if asks else None
    spread = best_ask - best_bid if best_bid is not None and best_ask is not None else None
    mid = (best_bid + best_ask) / 2 if spread is not None else None
    return {
        "bids": bids,
        "asks": asks,
        "bestBid": best_bid,
        "bestAsk": best_ask,
        "spread": spread,
        "mid": mid,
        "lastTradePrice": num(raw, "last_trade_price", "lastTradePrice") or None,
        "minOrderSize": num(raw, "min_order_size", "minOrderSize"),
        "tickSize": num(raw, "tick_size", "tickSize"),
        "negRisk": raw.get("neg_risk") is True or raw.get("negRisk") is True,
        "timestamp": pick(raw, "timestamp"),
    }


def history(raw: Any) -> list[dict[str, float]]:
    """价格历史摊成 [{price, timestamp}]。上游是 {history:[{t, p}]}。"""
    rows = raw.get("history") if isinstance(raw, dict) else raw
    if not isinstance(rows, list):
        return []
    points = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        points.append(
            {
                "price": num(row, "p", "price"),
                "timestamp": num(row, "t", "timestamp"),
            }
        )
    return points


def trade(raw: dict[str, Any]) -> dict[str, Any]:
    return {
        "wallet": pick(raw, "proxy_wallet", "proxyWallet") or "",
        "conditionId": pick(raw, "condition_id", "conditionId"),
        "tokenId": pick(raw, "token_id", "tokenId", "asset"),
        "title": pick(raw, "title"),
        "slug": pick(raw, "slug"),
        "eventSlug": pick(raw, "event_slug", "eventSlug"),
        "outcome": pick(raw, "outcome"),
        "side": pick(raw, "side") or "BUY",
        "size": num(raw, "size"),
        "price": num(raw, "price"),
        "timestamp": num(raw, "timestamp"),
        "transactionHash": pick(raw, "transaction_hash", "transactionHash"),
        "name": pick(raw, "name"),
        "pseudonym": pick(raw, "pseudonym"),
    }


def series_event(raw: dict[str, Any]) -> dict[str, Any]:
    """同一系列里的一个到期日。标签只用到期时间、状态和第一个结果的现价。

    系列列表里的市场是完整对象，价格和详情接口一样放在 JSON 字符串里。
    """
    markets = [row for row in raw.get("markets") or [] if isinstance(row, dict)]
    prices = markets[0].get("outcomePrices") if markets else None
    if isinstance(prices, str):
        try:
            prices = json.loads(prices)
        except ValueError:
            prices = []
    price = num({"price": prices[0]}, "price") if isinstance(prices, list) and prices else None
    return {
        "id": str(pick(raw, "id") or ""),
        "slug": pick(raw, "slug") or "",
        "title": pick(raw, "title") or "",
        "endDate": pick(raw, "endDate", "end_date"),
        "closed": raw.get("closed") is True,
        "price": price,
    }


def page(raw: Any, convert) -> dict[str, Any]:
    """v1 返回裸数组，v2 返回 {data, pagination}，两种都认。"""
    if isinstance(raw, list):
        rows, pagination = raw, {}
    elif isinstance(raw, dict):
        rows = raw.get("data") or []
        pagination = raw.get("pagination") or {}
    else:
        rows, pagination = [], {}
    return {
        "data": [convert(row) for row in rows if isinstance(row, dict)],
        "nextCursor": pagination.get("next_cursor"),
        "hasMore": bool(pagination.get("has_more")),
    }
