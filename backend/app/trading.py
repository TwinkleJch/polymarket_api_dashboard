"""交易只在明确开启时加载签名器。充值不经过这里，也不会签名或广播。

签名交给官方 polymarket-client：它按钱包类型选择签名方式，
Deposit Wallet 会走签名类型 3，不在这里手写。
"""

from typing import Any

from .config import Settings, get_settings

_client = None


class TradingDisabled(RuntimeError):
    pass


async def _open():
    global _client
    settings = get_settings()
    if not settings.polymarket_enable_trading:
        raise TradingDisabled("交易未开启。在 .env.trading 里把开关改为 1 后重启。")
    if not settings.polymarket_signer_private_key:
        raise TradingDisabled("尚未配置订单签名器。")
    if _client is None:
        from polymarket import AsyncSecureClient

        _client = await AsyncSecureClient.create(
            private_key=settings.polymarket_signer_private_key,
            wallet=settings.polymarket_wallet_address or None,
        )
    return _client


def status(settings: Settings) -> dict[str, Any]:
    return {
        "configured": bool(settings.polymarket_signer_private_key),
        "enabled": settings.polymarket_enable_trading,
        "connected": _client is not None,
        "account": None,
        "readiness": None,
        "error": None,
    }


async def connect() -> dict[str, Any]:
    trading = await _open()
    balance = await trading.get_balance_allowance()
    open_orders = await trading.get_open_orders()
    cash = _amount(balance)
    return {
        "configured": True,
        "enabled": True,
        "connected": True,
        "account": {"signer": getattr(trading, "signer_address", None)},
        "readiness": {
            "balance": cash,
            "availableBalance": cash,
            "collateralApproved": True,
            "openOrders": len(open_orders or []),
            "regionBlocked": False,
            "closedOnly": False,
        },
        "error": None,
    }


async def orders() -> list[dict[str, Any]]:
    trading = await _open()
    rows = await trading.get_open_orders() or []
    return [_order(row) for row in rows]


async def preview(draft: dict[str, Any]) -> dict[str, Any]:
    price = float(draft["price"])
    quantity = float(draft["quantity"])
    return {
        "draft": draft,
        "estimate": {
            "notional": round(price * quantity, 4),
            "price": price,
            "quantity": quantity,
        },
    }


async def confirm(draft: dict[str, Any]) -> dict[str, Any]:
    trading = await _open()
    kind = draft.get("kind")
    if kind == "market":
        signed = await trading.create_market_order(
            asset_id=draft["tokenId"],
            side=draft["side"],
            amount=str(draft["quantity"]),
        )
    else:
        signed = await trading.create_limit_order(
            asset_id=draft["tokenId"],
            side=draft["side"],
            price=str(draft["price"]),
            size=str(draft["quantity"]),
        )
    result = await trading.post_order(signed)
    return result if isinstance(result, dict) else {"result": str(result)}


async def cancel(ids: list[str]) -> dict[str, Any]:
    trading = await _open()
    result = await trading.cancel_orders(ids)
    return result if isinstance(result, dict) else {"canceled": ids}


def _order(row: Any) -> dict[str, Any]:
    data = row if isinstance(row, dict) else vars(row)
    return {
        "id": data.get("id"),
        "conditionId": data.get("market") or data.get("condition_id"),
        "tokenId": data.get("asset_id") or data.get("token_id"),
        "side": data.get("side"),
        "price": _amount(data.get("price")),
        "originalSize": _amount(data.get("original_size") or data.get("size")),
        "sizeMatched": _amount(data.get("size_matched")),
        "outcome": data.get("outcome"),
        "orderType": data.get("order_type") or data.get("type"),
        "status": data.get("status"),
        "createdAt": data.get("created_at"),
        "expiresAt": data.get("expiration"),
    }


def _amount(payload: Any) -> float:
    if isinstance(payload, dict):
        payload = payload.get("balance") or payload.get("amount") or 0
    try:
        return float(payload or 0)
    except (TypeError, ValueError):
        return 0.0
