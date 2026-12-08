"""本机交易终端。只监听 loopback，页面和接口走同一来源。"""

import asyncio
import secrets
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import comments, discovery, trading
from .journal import JournalUnavailable, OrderUnknown
from .config import clear_settings_cache, get_settings
from .normalize import (
    activity,
    book as normalize_book,
    history as normalize_history,
    page,
    position,
    series_event,
    trade,
)
from .stream import MarketStream
from .upstream import close, get_json, post_json

WEB_DIR = Path(__file__).resolve().parents[2] / "src" / "web"
# 本机充值二维码，不入库。
DEPOSIT_QR = Path(__file__).resolve().parents[2] / ".local" / "deposit-bnb.png"
# Vue 构建产物。存在时优先用它，找不到再退回下面的白名单。
DIST_DIR = Path(__file__).resolve().parents[2] / "web" / "dist"
STATIC_FILES = {
    "/": "index.html",
    "/app.js": "app.js",
    "/style.css": "style.css",
    "/deposit-bnb.png": "deposit-bnb.png",
    "/favicon.svg": "favicon.svg",
}

app = FastAPI(title="Polymarket 交易终端")
stream = MarketStream()
token = secrets.token_hex(32)
sockets: dict[WebSocket, set[str]] = {}


def locale_of(request: Request) -> str:
    return "en" if request.query_params.get("locale") == "en" else "zh"


def require_same_origin(request: Request) -> None:
    host = request.headers.get("host", "")
    origin = request.headers.get("origin")
    if origin and origin != "http://" + host:
        raise HTTPException(403, "仅允许本机同源访问")


def require_mutation(request: Request) -> None:
    require_same_origin(request)
    given = request.headers.get("x-terminal-token", "")
    if not secrets.compare_digest(given, token):
        raise HTTPException(403, "页面会话已失效，请刷新后再操作")


@app.on_event("startup")
async def startup() -> None:
    stream.on(_broadcast_market)
    await stream.start()
    # 启动配置文件监听，支持热重载
    asyncio.create_task(_watch_config())


@app.on_event("shutdown")
async def shutdown() -> None:
    await stream.stop()
    await close()


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; connect-src 'self'; img-src 'self' https: data:; "
        "style-src 'self' 'unsafe-inline'; script-src 'self'; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    )
    return response


@app.get("/api/health")
async def health() -> dict:
    return {"ok": True, "connected": stream.connected, "clients": len(sockets)}


@app.get("/api/config")
async def config() -> dict:
    settings = get_settings()
    return {
        "walletAddress": settings.polymarket_wallet_address or None,
        "csrfToken": token,
        "bnbQrAddress": settings.polymarket_bnb_qr_address or None,
    }


@app.get("/api/deposit-qr")
async def deposit_qr() -> FileResponse:
    """本机充值二维码。图片不随仓库分发，没有配置地址或没有图片时返回 404。"""
    settings = get_settings()
    if not settings.polymarket_bnb_qr_address:
        raise HTTPException(404, "没有配置充值二维码")
    if not DEPOSIT_QR.is_file():
        raise HTTPException(404, "没有找到二维码图片")
    return FileResponse(DEPOSIT_QR, media_type="image/png", headers={"Cache-Control": "no-store"})


@app.get("/api/categories")
async def categories(request: Request) -> dict:
    return await discovery.categories(locale_of(request))


@app.get("/api/category-tags")
async def category_tags(request: Request) -> list:
    category = request.query_params.get("category") or "all"
    return await discovery.category_tags(category, locale_of(request))


@app.get("/api/markets")
async def markets(request: Request) -> dict:
    query = dict(request.query_params)
    query["locale"] = locale_of(request)
    return await discovery.events(query)


@app.get("/api/event")
async def event(request: Request) -> dict:
    settings = get_settings()
    slug = request.query_params.get("slug")
    event_id = request.query_params.get("id")
    if event_id:
        return await get_json(f"{settings.gamma_url}/events/{event_id}", {"locale": locale_of(request)})
    if not slug:
        raise HTTPException(400, "缺少事件标识")
    return await get_json(f"{settings.gamma_url}/events/slug/{slug}", {"locale": locale_of(request)})


@app.get("/api/series")
async def series(request: Request) -> list:
    """同一系列的不同到期日。上游不认 slug，只能用事件里带的数字 id。"""
    series_id = request.query_params.get("id") or ""
    if not series_id.isdigit() or len(series_id) > 12:
        raise HTTPException(400, "系列标识无效")
    settings = get_settings()
    query = {
        "series_id": series_id,
        "order": "endDate",
        "locale": locale_of(request),
    }
    # 票房、球赛这类系列能有几百场，按结束时间正序取一百条只会拿到最早的一批，
    # 正在交易的和还没到期的一个都看不到。未结束的全部取；已结束的倒序取最近
    # 几条给「过去」用，够翻看又不至于把整个系列拖下来。
    open_raw, past_raw = await asyncio.gather(
        get_json(f"{settings.gamma_url}/events", {**query, "closed": "false", "ascending": "true", "limit": 100}),
        get_json(f"{settings.gamma_url}/events", {**query, "closed": "true", "ascending": "false", "limit": 12}),
    )
    rows = [
        series_event(item)
        for batch in (open_raw, past_raw)
        if isinstance(batch, list)
        for item in batch
        if isinstance(item, dict)
    ]
    # 两批拼回来按结束时间正序，前端从左到右就是时间顺序。
    rows.sort(key=lambda row: row.get("endDate") or "9999")
    return rows


@app.get("/api/market")
async def market(request: Request) -> Any:
    # 上游按 condition_ids 返回的是市场数组，不是单个对象。
    # 标成 dict 会被响应校验拒掉，持仓和挂单就跳不进这个市场。
    condition = request.query_params.get("conditionId") or ""
    if len(condition) != 66 or not condition.startswith("0x"):
        raise HTTPException(400, "市场标识无效")
    settings = get_settings()
    return await get_json(
        f"{settings.gamma_url}/markets",
        {"condition_ids": condition, "locale": locale_of(request)},
    )


@app.get("/api/comments")
async def event_comments(request: Request) -> dict:
    """事件评论。中文界面附译文，英文界面只回原文。"""
    event_id = request.query_params.get("event") or ""
    if not comments.COMMENT_ID.fullmatch(event_id):
        raise HTTPException(400, "事件标识无效")
    return await comments.fetch(event_id, locale_of(request))


@app.get("/api/book")
async def book(tokenId: str) -> dict:
    settings = get_settings()
    raw = await get_json(f"{settings.clob_url}/book", {"token_id": tokenId})
    return normalize_book(raw)


@app.get("/api/history")
async def history(tokenId: str, interval: str = "1d") -> list:
    if interval not in {"1h", "6h", "1d", "1w", "1m", "max"}:
        raise HTTPException(400, "历史区间无效")
    settings = get_settings()
    # 上游对 1w 和 1m 强制要求 fidelity（分钟），不传直接 400。其他区间不用。
    fidelity = {"1w": 60, "1m": 240}.get(interval)
    raw = await get_json(
        f"{settings.clob_url}/prices-history",
        {"market": tokenId, "interval": interval, "fidelity": fidelity},
    )
    return normalize_history(raw)


@app.get("/api/positions")
async def positions(request: Request, limit: int = 500) -> dict:
    settings = get_settings()
    wallet = settings.polymarket_wallet_address
    if not wallet:
        return {"open": [], "redeemable": [], "valuable": []}
    # 首页只显示 8 条，完整列表页才拉 500 条
    if limit < 1 or limit > 500:
        limit = 500
    raw = await get_json(f"{settings.data_url}/v2/positions", {"user": wallet, "limit": limit})
    rows = await discovery.localize(page(raw, position)["data"], locale_of(request))
    redeemable = [row for row in rows if row.get("status") == "REDEEMABLE"]
    return {
        "open": [row for row in rows if row.get("status") != "REDEEMABLE"],
        "redeemable": redeemable,
        "valuable": [row for row in redeemable if row["currentPrice"] > 0.5],
    }


@app.get("/api/activity")
async def activity_feed(request: Request, cursor: str | None = None) -> dict:
    return await _account_page(request, "/v2/activity", cursor, activity)


@app.get("/api/trades")
async def trades(request: Request, cursor: str | None = None) -> dict:
    settings = get_settings()
    raw = await get_json(
        f"{settings.data_url}/v2/trades",
        {"limit": 50, "cursor": cursor},
    )
    result = page(raw, trade)
    result["data"] = await discovery.localize(result["data"], locale_of(request))
    return result


@app.get("/api/transfers")
async def transfers() -> dict:
    settings = get_settings()
    wallet = settings.polymarket_wallet_address
    if not wallet:
        return {"data": [], "hasMore": False}
    raw = await get_json(
        f"{settings.data_url}/v2/activity",
        {"user": wallet, "limit": 100, "type": "DEPOSIT,WITHDRAWAL", "exclude_deposits_withdrawals": False},
    )
    return page(raw, activity)


@app.get("/api/deposit")
async def deposit() -> dict:
    """只申请收款地址和查询到账，不签名、不广播。"""
    settings = get_settings()
    wallet = settings.polymarket_wallet_address
    if not wallet:
        raise HTTPException(400, "尚未设置看盘钱包地址，无法申请入金地址")
    # 到账查询跟前两个一起发。上游 /status 没有在途转账时直接返回 500，
    # 而通用重试会把它拖到数秒，所以这里单独发一次、短超时，失败就当没有在途转账。
    assets, addresses, transactions = await _gather(
        get_json(f"{settings.bridge_url}/supported-assets"),
        post_json(f"{settings.bridge_url}/deposit", {"address": wallet}),
        _bridge_status(f"{settings.bridge_url}/status/{wallet}"),
    )
    return {
        "assets": assets.get("supportedAssets") or assets,
        "addresses": addresses.get("address") or addresses,
        "transactions": transactions.get("transactions") or [],
    }


@app.get("/api/trading/status")
async def trading_status() -> dict:
    return trading.status(get_settings())


@app.get("/api/trading/orders")
async def trading_orders(request: Request) -> list:
    locale = locale_of(request)
    # 跟持仓、成交一样走一次本地化，子市场才会显示「事件 · 子项」。
    return await discovery.localize(await trading.orders(locale), locale)


@app.get("/api/trading/result")
async def trading_result(id: str) -> JSONResponse:
    """一笔提交的结果。还没定论或没有这笔记录时返回 null，前端据此继续核对。"""
    try:
        return JSONResponse(trading.result(id))
    except JournalUnavailable as error:
        return JSONResponse({"error": str(error)}, status_code=503)


@app.post("/api/trading/{method}")
async def trading_action(method: str, request: Request) -> dict:
    require_mutation(request)
    if method not in {"connect", "preview", "confirm", "cancel", "acknowledge", "redeem"}:
        raise HTTPException(404, "接口不存在")
    body = await request.json()
    try:
        if method == "connect":
            return await trading.connect()
        if method == "preview":
            return await trading.preview(body)
        if method == "confirm":
            return await trading.confirm(body)
        if method == "cancel":
            return await trading.cancel(body.get("ids") or [])
        if method == "redeem":
            return await trading.redeem()
        preview_id = body.get("id") if isinstance(body, dict) else None
        if not isinstance(preview_id, str):
            raise OrderUnknown("没有待核对的订单")
        return trading.acknowledge(preview_id)
    except trading.OrderRejected as error:
        return JSONResponse({"error": str(error)}, status_code=400)
    except OrderUnknown as error:
        return JSONResponse({"error": str(error), "code": "order_unknown"}, status_code=409)
    except (trading.TradingDisabled, JournalUnavailable) as error:
        return JSONResponse({"error": str(error)}, status_code=409)


@app.websocket("/ws/market")
async def market_socket(socket: WebSocket) -> None:
    host = socket.headers.get("host", "")
    if socket.headers.get("origin") != "http://" + host:
        await socket.close(code=1008)
        return
    await socket.accept()
    sockets[socket] = set()
    try:
        while True:
            message = await socket.receive_json()
            if message.get("type") != "subscribe":
                continue
            tokens = message.get("tokenIds") or []
            if len(tokens) > 32 or not all(str(item).isdigit() for item in tokens):
                await socket.send_json({"type": "error", "message": "订阅列表无效或超过 32 个结果"})
                continue
            sockets[socket] = set(tokens)
            await stream.set_tokens(set().union(*sockets.values()))
    except WebSocketDisconnect:
        pass
    finally:
        sockets.pop(socket, None)
        await stream.set_tokens(set().union(*sockets.values()) if sockets else set())


def dist_file(path: str) -> Path | None:
    """只认 dist 目录里的真实文件。`..` 和目录穿越一律当没找到。"""
    if not DIST_DIR.is_dir():
        return None
    candidate = (DIST_DIR / (path or "index.html")).resolve()
    if not candidate.is_relative_to(DIST_DIR.resolve()) or not candidate.is_file():
        return None
    return candidate


@app.get("/{path:path}")
async def frontend(path: str) -> FileResponse:
    built = dist_file(path)
    if built is not None:
        # 文件名带哈希，但 index.html 不带。不禁掉缓存的话，构建后浏览器
        # 还是拿着旧的 index.html，继续加载上一版的脚本。
        return FileResponse(built, headers={"Cache-Control": "no-store"})
    name = STATIC_FILES.get("/" + path)
    if name is None:
        raise HTTPException(404, "页面不存在")
    return FileResponse(WEB_DIR / name)


async def _account_page(request: Request, path: str, cursor: str | None, convert) -> dict:
    settings = get_settings()
    wallet = settings.polymarket_wallet_address
    if not wallet:
        return {"data": [], "hasMore": False}
    raw = await get_json(f"{settings.data_url}{path}", {"user": wallet, "limit": 50, "cursor": cursor})
    result = page(raw, convert)
    result["data"] = await discovery.localize(result["data"], locale_of(request))
    return result


def _broadcast_market(event: dict) -> None:
    """行情回调来自流的任务，转发时不能阻塞它。"""
    import asyncio

    token_id = event.get("tokenId")
    if event.get("kind") == "book" and token_id in stream.books:
        data = normalize_book(stream.books[token_id])
        data["source"] = "stream"
        data["updatedAt"] = int(time.time() * 1000)
        payload = {"type": "book", "tokenId": token_id, "data": data}
    else:
        payload = {"type": "connection", "connected": stream.connected}
    for socket, tokens in list(sockets.items()):
        if token_id and token_id not in tokens:
            continue
        asyncio.create_task(_send(socket, payload))


async def _send(socket: WebSocket, payload: dict) -> None:
    try:
        await socket.send_json(payload)
    except Exception:
        sockets.pop(socket, None)


async def _bridge_status(url: str) -> dict:
    """到账状态。上游没有在途转账时固定返回 500，不重试。"""
    from .upstream import client

    try:
        response = await client().get(url, timeout=3.0)
    except Exception:
        return {}
    if response.status_code != 200:
        return {}
    try:
        return response.json()
    except Exception:
        return {}


async def _gather(*awaitables):
    import asyncio

    return await asyncio.gather(*awaitables)


async def _watch_config() -> None:
    """监听配置文件变化，自动清除缓存。"""
    try:
        from watchfiles import awatch
    except ImportError:
        return  # watchfiles 未安装，跳过热重载

    env_files = [Path(".env"), Path(".env.trading")]
    existing = [f for f in env_files if f.exists()]
    if not existing:
        return

    async for changes in awatch(*existing, stop_event=None):
        # 配置文件变化，清除缓存
        clear_settings_cache()
        # 给用户一点提示（开发时有用）
        print(f"配置文件已更新，缓存已清除")


@app.exception_handler(HTTPException)
async def http_error(_, exc: HTTPException) -> JSONResponse:
    return JSONResponse({"error": exc.detail, "code": "request_error"}, status_code=exc.status_code)
