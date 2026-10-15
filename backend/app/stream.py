"""公开行情流。只订阅当前页面需要的 token，断线后自动重连。"""

import asyncio
import json
from typing import Any

import websockets

from .config import get_settings


class MarketStream:
    def __init__(self) -> None:
        self.books: dict[str, dict[str, Any]] = {}
        self.tokens: set[str] = set()
        self.connected = False
        self._listeners: list = []
        self._socket = None
        self._task: asyncio.Task | None = None
        self._backoff = 3.0  # 当前重连延迟，连接成功后重置为 3 秒

    def on(self, listener) -> None:
        self._listeners.append(listener)

    def emit(self, event: dict[str, Any]) -> None:
        for listener in self._listeners:
            listener(event)

    async def set_tokens(self, tokens: set[str]) -> None:
        if tokens == self.tokens:
            return
        self.tokens = tokens
        if self._socket is not None:
            await self._send_subscription()

    async def start(self) -> None:
        if self._task is None:
            self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            self._task = None
        if self._socket is not None:
            await self._socket.close()

    async def _send_subscription(self) -> None:
        if self._socket is None:
            return
        await self._socket.send(
            json.dumps(
                {
                    "assets_ids": list(self.tokens),
                    "type": "market",
                    "custom_feature_enabled": True,
                }
            )
        )

    async def _run(self) -> None:
        settings = get_settings()
        while True:
            try:
                async with websockets.connect(settings.market_ws_url, proxy=None) as socket:
                    self._socket = socket
                    self.connected = True
                    self._backoff = 3.0  # 连接成功，重置退避
                    self.emit({"kind": "connected"})
                    await self._send_subscription()
                    async for raw in socket:
                        self._handle(raw)
            except asyncio.CancelledError:
                raise
            except Exception:
                self.connected = False
                self._socket = None
                self.emit({"kind": "disconnected"})
                await asyncio.sleep(self._backoff)
                self._backoff = min(self._backoff * 2, 60.0)  # 指数退避，上限 60 秒

    def _handle(self, raw: str | bytes) -> None:
        try:
            message = json.loads(raw)
        except json.JSONDecodeError:
            return
        events = message if isinstance(message, list) else [message]
        for event in events:
            token = str(event.get("asset_id") or event.get("assetId") or "")
            if not token:
                continue
            if event.get("event_type") == "book" or "bids" in event:
                self.books[token] = event
            self.emit({"kind": "book", "tokenId": token})
