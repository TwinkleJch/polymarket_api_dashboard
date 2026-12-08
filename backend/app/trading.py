"""交易只在明确开启时加载签名器。充值不经过这里，也不会签名或广播。

签名交给官方 polymarket-client：它按钱包类型选择签名方式，
Deposit Wallet 会走签名类型 3，不在这里手写。
"""

import asyncio
import json
import time
import uuid
from pathlib import Path
from typing import Any

from .config import Settings, get_settings
from .journal import Journal, JournalUnavailable, OrderUnknown
from .normalize import book as normalize_book
from .upstream import get_json

_client = None
_readiness: dict[str, Any] | None = None
_previews: dict[str, dict[str, Any]] = {}
_preview_lock = asyncio.Lock()
_journal: Journal | None = None
PREVIEW_SECONDS = 30
# 跟仓库里其他本地运行数据放一起，这个目录已在 .gitignore 里。
JOURNAL_PATH = Path(__file__).resolve().parents[2] / ".local" / "order-journal.json"


class TradingDisabled(RuntimeError):
    pass


class OrderRejected(ValueError):
    """预览阶段拒绝的订单。消息直接展示给用户。"""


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


def journal() -> Journal:
    """订单记录只在第一次用到时读取。文件损坏会在这里抛出。"""
    global _journal
    if _journal is None:
        _journal = Journal(JOURNAL_PATH)
    return _journal


def status(settings: Settings) -> dict[str, Any]:
    # 记录读不出来时照样返回状态，但带上错误，前端据此停用下单。
    unresolved: list[dict[str, Any]] = []
    error = None
    try:
        unresolved = journal().unresolved()
    except JournalUnavailable as failure:
        error = str(failure)
    return {
        "configured": bool(settings.polymarket_signer_private_key),
        "enabled": settings.polymarket_enable_trading,
        "connected": _client is not None,
        "account": None,
        "readiness": _readiness,
        "unresolved": unresolved,
        "error": error,
    }


async def connect() -> dict[str, Any]:
    global _readiness
    trading = await _open()
    balance = await trading.get_balance_allowance(asset_type="COLLATERAL")
    open_orders = await _collect(trading.list_open_orders())
    # 余额是最小单位的整数，pUSD 是 6 位小数。
    cash = round(balance.balance / 1_000_000, 6)
    # 买入挂单还没成交的部分已经占用现金，可用要扣掉，和预览时的口径一致。
    reserved = sum(
        max(0.0, _amount(row.original_size) - _amount(row.size_matched))
        * _amount(row.price)
        for row in open_orders
        if row.side == "BUY"
    )
    _readiness = {
        "balance": cash,
        "availableBalance": round(max(0.0, cash - reserved), 6),
        "collateralApproved": True,
        "openOrders": len(open_orders or []),
        "regionBlocked": False,
        "closedOnly": False,
    }
    return {
        "configured": True,
        "enabled": True,
        "connected": True,
        "account": {"signer": getattr(trading, "signer_address", None)},
        "readiness": _readiness,
        "error": None,
    }


async def orders(locale: str = "zh") -> list[dict[str, Any]]:
    trading = await _open()
    rows = await _collect(trading.list_open_orders())
    result = [_order(row) for row in rows]
    await _with_titles(result, locale)
    return result


async def _with_titles(rows: list[dict[str, Any]], locale: str) -> None:
    """挂单接口只回 conditionId，没有市场标题，向 gamma 按批补一次。

    标题只用于展示，补不上就留空由前端显示「—」，不影响撤单。
    gamma 认重复的 condition_ids 参数，不认逗号拼接；参数必须交给 httpx 编码，
    自己拼好的 URL 会被它当成没带筛选条件，返回整页无关市场。
    """
    conditions = list(dict.fromkeys(row["conditionId"] for row in rows if row.get("conditionId")))
    if not conditions:
        return
    settings = get_settings()
    found: dict[str, dict[str, Any]] = {}
    for start in range(0, len(conditions), 20):
        params: dict[str, Any] = {
            "condition_ids": conditions[start : start + 20],
            "locale": locale,
            "limit": 50,
        }
        try:
            result = await get_json(settings.gamma_url + "/markets", params)
        except Exception:
            continue
        for market in result if isinstance(result, list) else []:
            if market.get("conditionId"):
                found[market["conditionId"]] = market
    for row in rows:
        market = found.get(row.get("conditionId") or "")
        if market:
            row["title"] = market.get("question") or ""
            row["eventSlug"] = next(
                (item.get("slug") for item in market.get("events") or [] if item.get("slug")), ""
            )
        else:
            row["title"] = row.get("title") or ""
            row.setdefault("eventSlug", "")


async def _collect(paginator) -> list[Any]:
    """分页器逐页取出，摊平成一个列表。"""
    rows = []
    async for page in paginator:
        rows.extend(page.items)
    return rows


def parse_draft(value: Any) -> dict[str, Any]:
    """校验浏览器传来的下单参数，金额和价格都以数字返回。"""
    if not isinstance(value, dict):
        raise OrderRejected("订单参数不能为空")
    token_id = value.get("tokenId")
    if not isinstance(token_id, str) or not token_id.isdigit() or len(token_id) > 78:
        raise OrderRejected("结果 token 无效")
    condition_id = value.get("conditionId")
    if (
        not isinstance(condition_id, str)
        or len(condition_id) != 66
        or not condition_id.startswith("0x")
    ):
        raise OrderRejected("市场标识无效")
    side = value.get("side")
    if side not in ("BUY", "SELL"):
        raise OrderRejected("请选择买入或卖出")
    kind = value.get("kind")
    if kind not in ("limit", "market"):
        raise OrderRejected("订单类型无效")
    price = _decimal(value.get("price"))
    quantity = _decimal(value.get("quantity"))
    if price is None or not 0 < price < 1:
        raise OrderRejected("价格必须大于 0 且小于 1")
    if quantity is None or not 0 < quantity <= 1_000_000:
        raise OrderRejected("金额或股数必须在 0 到 1,000,000 之间")
    if abs(quantity * 1e6 - round(quantity * 1e6)) > 1e-5:
        raise OrderRejected("金额或股数最多支持 6 位小数")
    budget = kind == "market" and side == "BUY"
    if not budget and abs(quantity * 100 - round(quantity * 100)) > 1e-7:
        raise OrderRejected("股数最多支持 2 位小数")
    time_in_force = value.get("timeInForce")
    allowed = ("GTC", "GTD") if kind == "limit" else ("FAK", "FOK")
    if time_in_force not in allowed:
        raise OrderRejected("订单有效期与类型不匹配")
    post_only = value.get("postOnly") is True
    if kind == "market" and post_only:
        raise OrderRejected("市价单不能选择只挂单")
    expiration = None
    if time_in_force == "GTD":
        expiration = _decimal(value.get("expiration"))
        if expiration is None or expiration < time.time() + 180:
            raise OrderRejected("到期时间至少需要在 3 分钟之后")
        expiration = int(expiration)
    return {
        "tokenId": token_id,
        "conditionId": condition_id,
        "side": side,
        "kind": kind,
        "price": price,
        "quantity": quantity,
        "timeInForce": time_in_force,
        "postOnly": post_only,
        "expiration": expiration,
    }


def _decimal(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value or value in (float("inf"), float("-inf")):
        return None
    return float(value)


def check_book(draft: dict[str, Any], book: dict[str, Any]) -> None:
    """按交易所返回的最小变动和最小数量校验，浏览器传来的约束不可信。"""
    tick = book.get("tickSize") or 0
    minimum = book.get("minOrderSize") or 0
    if not tick or not minimum:
        raise OrderRejected("交易所未返回完整的下单约束，请刷新后重试")
    if abs(draft["price"] / tick - round(draft["price"] / tick)) > 1e-7:
        raise OrderRejected("价格必须符合最小变动单位 " + str(tick))
    if not tick <= draft["price"] <= 1 - tick:
        raise OrderRejected("价格超出市场允许的范围")
    budget = draft["kind"] == "market" and draft["side"] == "BUY"
    if not budget and draft["quantity"] < minimum:
        raise OrderRejected("最小下单数量为 " + str(minimum) + " 股")
    if budget and draft["quantity"] < 1:
        raise OrderRejected("市价买入金额至少为 1 pUSD")
    if draft["postOnly"] and (
        (
            draft["side"] == "BUY"
            and book.get("bestAsk") is not None
            and draft["price"] >= book["bestAsk"]
        )
        or (
            draft["side"] == "SELL"
            and book.get("bestBid") is not None
            and draft["price"] <= book["bestBid"]
        )
    ):
        raise OrderRejected("当前价格会立即成交，不能使用只挂单")


def estimate_fill(draft: dict[str, Any], book: dict[str, Any]) -> dict[str, Any]:
    """按保护价范围内的盘口估算能成交多少。"""
    budget = draft["kind"] == "market" and draft["side"] == "BUY"
    remaining = draft["quantity"]
    shares = 0.0
    notional = 0.0
    levels = book["asks"] if draft["side"] == "BUY" else book["bids"]
    for level in levels:
        if draft["side"] == "BUY" and level["price"] > draft["price"]:
            break
        if draft["side"] == "SELL" and level["price"] < draft["price"]:
            break
        take = min(level["size"], remaining / level["price"] if budget else remaining)
        shares += take
        notional += take * level["price"]
        remaining -= take * level["price"] if budget else take
        if remaining < 1e-8:
            break
    return {
        "shares": round(shares, 6),
        "notional": round(notional, 4),
        "averagePrice": round(notional / shares, 6) if shares else None,
        "remaining": round(max(0.0, remaining), 6),
    }


def _json_list(value: Any) -> list[Any]:
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError:
            return []
        return parsed if isinstance(parsed, list) else []
    return []


async def _inventory(trading, token_id: str):
    """同一个结果可能记在两套持仓标准上，查空的那套余额和授权都是 0。

    只查一套会把另一套的持仓放行或误拦，所以两套都查，取有余额的那套。
    """
    queries = (
        {"asset_type": "CONDITIONAL", "asset_id": token_id},
        {"asset_type": "CONDITIONAL-V2", "token_id": token_id},
    )
    found = []
    for query in queries:
        try:
            found.append(await trading.get_balance_allowance(**query))
        except Exception:
            continue
    if not found:
        raise OrderRejected("暂时查不到可卖股数，请稍后重试")
    return max(found, key=lambda item: item.balance)


def _drop_expired(now: float) -> None:
    """清理过期预览。调用方必须已持有 _preview_lock。"""
    expired = [key for key, item in _previews.items() if item["expiresAt"] <= now]
    for key in expired:
        _previews.pop(key, None)


async def preview(raw: dict[str, Any]) -> dict[str, Any]:
    draft = parse_draft(raw)
    trading = await _open()
    settings = get_settings()
    markets = await get_json(
        f"{settings.gamma_url}/markets", {"condition_ids": draft["conditionId"]}
    )
    market = markets[0] if isinstance(markets, list) and markets else None
    if not isinstance(market, dict):
        raise OrderRejected("找不到这个市场")
    tokens = [str(item) for item in _json_list(market.get("clobTokenIds"))]
    try:
        token_index = tokens.index(draft["tokenId"])
    except ValueError:
        raise OrderRejected("市场与结果 token 不匹配") from None
    if (
        market.get("closed")
        or market.get("archived")
        or market.get("active") is False
        or market.get("acceptingOrders") is not True
    ):
        raise OrderRejected("市场当前不接受订单")
    book = normalize_book(
        await get_json(f"{settings.clob_url}/book", {"token_id": draft["tokenId"]})
    )
    check_book(draft, book)
    cash = await trading.get_balance_allowance(asset_type="COLLATERAL")
    inventory = await _inventory(trading, draft["tokenId"])
    orders = await _collect(trading.list_open_orders())
    reserved_cash = sum(
        max(0.0, _amount(row.original_size) - _amount(row.size_matched))
        * _amount(row.price)
        for row in orders
        if row.side == "BUY"
    )
    reserved_shares = sum(
        max(0.0, _amount(row.original_size) - _amount(row.size_matched))
        for row in orders
        if row.side == "SELL" and str(row.asset_id) == draft["tokenId"]
    )
    balance = max(0.0, cash.balance / 1_000_000 - reserved_cash)
    available = max(0.0, inventory.balance / 1_000_000 - reserved_shares)
    notional = (
        draft["quantity"]
        if draft["kind"] == "market" and draft["side"] == "BUY"
        else draft["price"] * draft["quantity"]
    )
    if draft["side"] == "BUY" and notional > balance + 1e-8:
        raise OrderRejected("可用余额不足（已扣除当前的买入挂单）")
    if draft["side"] == "SELL" and draft["quantity"] > available + 1e-8:
        raise OrderRejected("可卖股数不足（已扣除当前的卖出挂单）")
    if draft["side"] == "BUY" and not any(cash.allowances.values()):
        raise OrderRejected("钱包尚未完成交易授权")
    if draft["side"] == "SELL" and not any(inventory.allowances.values()):
        raise OrderRejected("持仓尚未完成卖出授权")
    estimate = estimate_fill(draft, book)
    if draft["kind"] == "market" and estimate["shares"] == 0:
        raise OrderRejected("价格保护范围内没有可成交的盘口")
    if draft["timeInForce"] == "FOK" and estimate["remaining"] > 1e-7:
        raise OrderRejected("当前盘口无法完全成交，请调整数量或价格保护")
    outcomes = _json_list(market.get("outcomes"))
    now = time.time()
    async with _preview_lock:
        _drop_expired(now)
        if len(_previews) >= 100:
            raise OrderRejected("预览请求过多，请稍后重试")
        preview_id = uuid.uuid4().hex
        result = {
            "id": preview_id,
            "draft": draft,
            "wallet": settings.polymarket_wallet_address,
            "title": market.get("question") or "",
            "outcome": outcomes[token_index] if token_index < len(outcomes) else "",
            "expiresAt": now + PREVIEW_SECONDS,
            "estimate": estimate,
            "balance": round(balance, 6),
            "availableShares": round(available, 6),
        }
        _previews[preview_id] = result
    return result


async def confirm(body: dict[str, Any]) -> dict[str, Any]:
    preview_id = body.get("id") if isinstance(body, dict) else None
    if not isinstance(preview_id, str):
        raise OrderRejected("预览已过期，请重新预览")
    # 这笔之前提交过就不再提交一次：有定论的把当时的结果返回，没定论的拒绝。
    previous = journal().get(preview_id)
    if previous is not None:
        return previous
    async with _preview_lock:
        stored = _previews.get(preview_id)
        if stored is None or stored["expiresAt"] <= time.time():
            raise OrderRejected("预览已过期，请重新预览")
        draft = stored["draft"]
    trading = await _open()
    # 先落盘再提交。落盘失败时 journal 会抛出，订单不会送出。
    journal().reserve(preview_id)
    # 签名器只在开启交易时才加载，所以异常类型也在这里导入。
    from polymarket.errors import RequestRejectedError

    try:
        result = await _submit(trading, draft)
    except RequestRejectedError as error:
        # 交易所明确拒绝，订单没送进去。记成已完成并带上原因，
        # 不能记成 unknown，否则这笔会锁住后续下单。
        result = {
            "ok": False,
            "code": error.code,
            "message": _REJECTED.get(error.code) or str(error) or "订单未被接受",
        }
    except Exception:
        journal().unknown(preview_id)
        raise
    async with _preview_lock:
        _previews.pop(preview_id, None)
    journal().finish(preview_id, result)
    return result


def _plain(value: float, decimals: int) -> str:
    """浮点收成固定小数位的十进制字符串。

    3.6¢ 存在浮点里是 0.036000000000000004，直接 str() 交给 SDK 会被当成
    超出最小变动的小数位拒掉。先按校验允许的位数收口，字符串里就没有尾巴。
    """
    return f"{value:.{decimals}f}"


async def _submit(trading, draft: dict[str, Any]) -> dict[str, Any]:
    price = _plain(draft["price"], 6)
    # 市价买入的数量是花费金额，允许 6 位小数；股数只允许 2 位。
    shares = draft["kind"] == "market" and draft["side"] == "BUY"
    quantity = _plain(draft["quantity"], 6 if shares else 2)
    if draft["kind"] == "market":
        order = (
            {
                "side": "BUY",
                "amount": quantity,
                "max_spend": quantity,
                "max_price": price,
            }
            if draft["side"] == "BUY"
            else {
                "side": "SELL",
                "shares": quantity,
                "min_price": price,
            }
        )
        signed = await trading.create_market_order(
            asset_id=draft["tokenId"],
            order_type=draft["timeInForce"],
            **order,
        )
    else:
        signed = await trading.create_limit_order(
            asset_id=draft["tokenId"],
            side=draft["side"],
            price=price,
            size=quantity,
            post_only=draft["postOnly"],
            expiration=draft["expiration"],
        )
    return _response(await trading.post_order(signed))


def result(preview_id: str) -> dict[str, Any] | None:
    """给前端回看一笔提交的结果。没有记录或还没定论时返回空。"""
    try:
        return journal().get(preview_id)
    except OrderUnknown:
        return None


def acknowledge(preview_id: str) -> dict[str, Any]:
    """人工核对后关闭这笔确认请求，只解除锁定，不撤单也不重新下单。"""
    journal().acknowledge(preview_id)
    return status(get_settings())


async def cancel(ids: list[str]) -> dict[str, Any]:
    trading = await _open()
    result = await trading.cancel_orders(order_ids=ids)
    return result if isinstance(result, dict) else {"canceled": ids}


def _response(result: Any) -> dict[str, Any]:
    """交易所的下单结果转成前端用的字段。拒绝时带上原因。"""
    if isinstance(result, dict):
        data = result
    elif hasattr(result, "model_dump"):
        data = result.model_dump()
    else:
        return {"ok": False, "message": "下单结果无法识别"}
    if data.get("ok") is True:
        return {
            "ok": True,
            "orderId": data.get("order_id"),
            "status": data.get("status"),
            "makingAmount": _amount(data.get("making_amount")),
            "takingAmount": _amount(data.get("taking_amount")),
        }
    code = data.get("code")
    return {
        "ok": False,
        "code": code,
        "message": _REJECTED.get(code) or data.get("message") or "订单未被接受",
    }


# 交易所拒绝下单时的原因。未收录的用它返回的原文。
_REJECTED = {
    "not_enough_balance": "余额或授权不足",
    "fak_not_filled": "保护价范围内没有可成交的对手盘，订单已取消",
    "fok_not_filled": "当前盘口无法一次性全部成交，订单已取消",
    "market_not_ready": "市场暂不接受新订单",
    "post_only_would_cross": "这个价格会立即成交，不能用只挂单",
    "post_only_mode": "当前只接受只挂单和撤单",
    "invalid_expiration": "到期时间无效",
    "invalid_nonce": "订单序号无效",
    "unmatched": "没有成交",
}


def _order(row: Any) -> dict[str, Any]:
    if isinstance(row, dict):
        data = row
    elif hasattr(row, "model_dump"):
        data = row.model_dump()
    else:
        data = vars(row)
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


def worth_redeeming(rows: list[dict[str, Any]]) -> list[str]:
    """已结算且还有价值的市场。

    赎回按 condition 一次结清该市场的全部结果，赢家和输家分不开，
    所以只看这个市场里有没有现价大于 0 的结果。全是 0 的就是 -100%，
    赎回也拿不回钱，不列入。
    """
    seen: list[str] = []
    for row in rows:
        if row.get("status") != "REDEEMABLE":
            continue
        condition_id = row.get("conditionId")
        if not isinstance(condition_id, str) or condition_id in seen:
            continue
        if not any(
            item.get("conditionId") == condition_id and float(item.get("currentPrice") or 0) > 0
            for item in rows
        ):
            continue
        seen.append(condition_id)
    return seen


async def redeemable_conditions() -> list[str]:
    """从持仓接口找出值得赎回的市场。不相信浏览器传来的列表。"""
    from .discovery import localize
    from .normalize import page, position

    settings = get_settings()
    wallet = settings.polymarket_wallet_address
    if not wallet:
        return []
    raw = await get_json(f"{settings.data_url}/v2/positions", {"user": wallet, "limit": 500})
    rows = await localize(page(raw, position)["data"], "zh")
    return worth_redeeming(rows)


async def redeem() -> dict[str, Any]:
    """赎回全部已结算且仍有价值的持仓。

    每个市场一笔链上交易，逐个等它确认再赎回下一个。中途失败时已经
    确认的不会重做，返回里带上完成了哪些、卡在哪个。
    """
    trading = await _open()
    conditions = await redeemable_conditions()
    if not conditions:
        raise OrderRejected("没有可赎回的持仓")
    done: list[dict[str, Any]] = []
    for condition_id in conditions:
        try:
            handle = await trading.redeem_positions(condition_id=condition_id)
            outcome = await handle.wait()
        except Exception as error:
            if isinstance(error, (TradingDisabled, OrderRejected)):
                raise
            return {"redeemed": done, "failed": condition_id, "error": str(error)}
        done.append({"conditionId": condition_id, "hash": outcome.transaction_hash})
    return {"redeemed": done, "failed": None, "error": None}
