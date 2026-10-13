"""上游请求。重试 425、429 和 5xx，超时给足，避免把排队中的请求判成失败。"""

import asyncio
import random
from typing import Any

import httpx

from .config import get_settings

_client: httpx.AsyncClient | None = None


def client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        settings = get_settings()
        proxy = settings.polymarket_https_proxy or None
        _client = httpx.AsyncClient(
            timeout=httpx.Timeout(30.0),
            proxy=proxy,
            headers={
                "User-Agent": "Mozilla/5.0",
                "Accept": "application/json",
            },
            follow_redirects=True,
        )
    return _client


async def post_json(url: str, body: dict[str, Any]) -> Any:
    response = await client().post(url, json=body)
    response.raise_for_status()
    return response.json()


async def get_json(url: str, params: dict[str, Any] | None = None) -> Any:
    cleaned = {k: v for k, v in (params or {}).items() if v is not None}
    last_error: Exception | None = None
    for attempt in range(4):
        try:
            response = await client().get(url, params=cleaned)
        except httpx.HTTPError as error:
            last_error = error
            if attempt == 3:
                raise
            await asyncio.sleep(_backoff(attempt))
            continue
        if response.status_code in (425, 429) or response.status_code >= 500:
            last_error = httpx.HTTPStatusError(
                "upstream retryable", request=response.request, response=response
            )
            if attempt == 3:
                response.raise_for_status()
            await asyncio.sleep(_backoff(attempt))
            continue
        response.raise_for_status()
        return response.json()
    raise last_error or RuntimeError("上游请求失败")


def _backoff(attempt: int) -> float:
    base = min(15.0, 0.5 * 2**attempt)
    return base * 0.75 + random.random() * base * 0.25


async def close() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None
