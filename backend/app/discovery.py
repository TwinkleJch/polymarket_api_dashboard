"""市场分类和列表。分类从官网公开导航读取，正文和脚本不执行。"""

import re
import time
from typing import Any
from urllib.parse import urlencode

from .config import get_settings
from .upstream import get_json

WEBSITE = "https://polymarket.com"
_cache: dict[str, tuple[float, Any]] = {}
NAV_LINK = re.compile(r'<a\b([^>]*)>([\s\S]*?)</a>')
TAG = re.compile(r"<[^>]+>")


async def cached(key: str, load, ttl: float = 300.0):
    hit = _cache.get(key)
    if hit and hit[0] > time.time():
        return hit[1]
    value = await load()
    _cache[key] = (time.time() + ttl, value)
    return value


def _text(value: str) -> str:
    value = TAG.sub("", value)
    return (
        value.replace("&amp;", "&")
        .replace("&#x27;", "'")
        .replace("&#39;", "'")
        .replace("&quot;", '"')
        .replace("&nbsp;", " ")
        .strip()
    )


def parse_navigation(html: str, locale: str) -> list[dict[str, str]]:
    items: list[dict[str, str]] = []
    for attrs, body in NAV_LINK.findall(html):
        if 'data-slot="nav-tab-item"' not in attrs:
            continue
        href = re.search(r'href="([^"]+)"', attrs)
        if not href or not href.group(1).startswith("/"):
            continue
        parts = [part for part in href.group(1).split("/") if part]
        if parts and parts[0] in ("zh", "en"):
            parts.pop(0)
        route = parts[0] if parts else "all"
        if route in ("combos", "perps", "breaking"):
            continue
        slug = (
            "mention-markets"
            if route == "mentions"
            else parts[1]
            if route == "pop-culture" and len(parts) > 1
            else route
        )
        label = _text(body)
        if not re.fullmatch(r"[a-z0-9-]+", slug) or not label:
            continue
        if any(item["slug"] == slug for item in items):
            continue
        items.append({"slug": slug, "label": label, "href": WEBSITE + href.group(1)})
    if not any(item["slug"] == "new" for item in items):
        prefix = "/zh" if locale == "zh" else ""
        items.insert(
            1,
            {
                "slug": "new",
                "label": "最新" if locale == "zh" else "New",
                "href": WEBSITE + prefix + "/new",
            },
        )
    return items


async def categories(locale: str) -> dict[str, Any]:
    # 导航来自 HTML，不能走 JSON 解析，单独取文本。
    async def load_html():
        from .upstream import client

        url = WEBSITE + ("/zh" if locale == "zh" else "")
        response = await client().get(url)
        response.raise_for_status()
        items = parse_navigation(response.text, locale)
        if len(items) < 5:
            raise RuntimeError("官网分类暂时无法读取，请稍后刷新")
        return {"items": items, "sourceUrl": url, "updatedAt": int(time.time() * 1000)}

    return await cached("navigation:" + locale, load_html)


async def category_tags(category: str, locale: str) -> Any:
    tag = "all" if category in ("new", "all") else category

    async def load():
        return await get_json(
            WEBSITE + "/api/tags/filteredBySlug",
            {"tag": tag, "status": "active", "locale": locale},
        )

    return await cached(f"tags:{tag}:{locale}", load)


def discovery_params(query: dict[str, str]) -> list[tuple[str, str]]:
    category = query.get("category") or "all"
    is_new = category == "new"
    allowed = {"volume24hr", "volume", "liquidity", "endDate", "createdAt", "startDate"}
    order = "startDate" if is_new else query.get("order") or "volume24hr"
    if order not in allowed and not is_new:
        order = "volume24hr"
    params = [
        ("locale", query.get("locale") or "zh"),
        ("limit", query.get("limit") or "24"),
        ("closed", "false"),
        ("order", order),
        ("ascending", "true" if order == "endDate" else "false"),
    ]
    tag = query.get("tag") or ("" if category in ("new", "all") else category)
    if tag:
        params.append(("tag_slug", tag))
    if query.get("cursor"):
        params.append(("after_cursor", query["cursor"]))
    if query.get("endDateMax"):
        params.append(("end_date_max", query["endDateMax"]))
    if is_new:
        recurrence = query.get("recurrence") or "none"
        if recurrence == "none":
            params.append(("exclude_tag_id", "101757"))
        elif recurrence != "all":
            params.append(("recurrence", recurrence))
        if not tag:
            params.append(("exclude_tag_id", "100639"))
            params.append(("exclude_tag_id", "102169"))
    return params


async def events(query: dict[str, str]) -> dict[str, Any]:
    settings = get_settings()
    result = await get_json(
        settings.gamma_url + "/events/keyset?" + urlencode(discovery_params(query))
    )
    return {
        "events": result.get("events") or [],
        "hasMore": bool(result.get("next_cursor")),
        "nextCursor": result.get("next_cursor"),
    }


async def localize(rows: list[dict[str, Any]], locale: str) -> list[dict[str, Any]]:
    """只替换展示文案，不改 token、conditionId 和金额。"""
    if locale == "en" or not rows:
        return rows
    slugs = list({row["eventSlug"] for row in rows if row.get("eventSlug")})
    found: dict[str, dict[str, Any]] = {}
    settings = get_settings()
    for start in range(0, len(slugs), 20):
        batch = slugs[start : start + 20]
        params = [("locale", locale), ("limit", "50")] + [("slug", slug) for slug in batch]
        try:
            result = await get_json(settings.gamma_url + "/events/keyset?" + urlencode(params))
        except Exception:
            continue
        for event in result.get("events") or []:
            found[event.get("slug", "")] = event
    localized = []
    for row in rows:
        event = found.get(row.get("eventSlug") or "")
        if not event:
            localized.append(row)
            continue
        markets = event.get("markets") or []
        market = next(
            (item for item in markets if item.get("conditionId") == row.get("conditionId")),
            None,
        )
        title = row.get("title")
        if market and market.get("groupItemTitle"):
            title = event.get("title", "") + " · " + market["groupItemTitle"]
        elif len(markets) == 1:
            title = event.get("title", title)
        localized.append({**row, "title": title})
    return localized
