"""上游字段有 snake_case 和 camelCase 两套，统一成前端用的 camelCase。"""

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
