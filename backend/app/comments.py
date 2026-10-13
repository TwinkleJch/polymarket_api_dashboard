"""事件评论。原文取自 Gamma，中文译文按评论 id 缓存。"""

import asyncio
import re
from typing import Any

from .config import get_settings
from .upstream import get_json

# 评论 id 是数字字符串。只允许这种形态进缓存键和上游参数。
COMMENT_ID = re.compile(r"^\d{1,20}$")
# 单条评论的翻译上限。Gamma 正文实测远小于此，超出的部分不送去翻译。
MAX_BODY = 4000
# 一次翻译请求合并的正文上限。接口对超长请求直接拒绝，留出余量。
BATCH_CHARS = 3500
# 同时发出的翻译请求数。
TRANSLATE_CONCURRENCY = 4
# 词典接口，免密钥。返回 [["译文", "检测到的语言"]]。
TRANSLATE_URL = "https://clients5.google.com/translate_a/t"
# 评论正文里不会出现的分隔符，用来把多条拼进一次请求再拆开。
SEPARATOR = "\n⸻\n"

_translations: dict[str, str] = {}


def normalize(raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """只留展示需要的字段，并按时间倒序。回复挂到它回复的那条下面。"""
    rows: dict[str, dict[str, Any]] = {}
    for item in raw:
        comment_id = str(item.get("id") or "")
        body = item.get("body")
        if not COMMENT_ID.fullmatch(comment_id) or not isinstance(body, str):
            continue
        profile = item.get("profile") or {}
        name = profile.get("name") or profile.get("pseudonym") or ""
        parent = str(item.get("parentCommentID") or "")
        rows[comment_id] = {
            "id": comment_id,
            "body": body[:MAX_BODY],
            "author": name if isinstance(name, str) else "",
            "createdAt": item.get("createdAt") or "",
            "reactions": _count(item.get("reactionCount")),
            "parentId": parent if COMMENT_ID.fullmatch(parent) else "",
            "replies": [],
        }
    for row in rows.values():
        parent = rows.get(row["parentId"])
        if parent is not None and parent is not row:
            parent["replies"].append(row)
    roots = [row for row in rows.values() if row["parentId"] not in rows or row["parentId"] == ""]
    # 回复链成环或指向自己时，上面的归属不会发生，这里兜底成顶层，避免整条消失。
    attached = {item["id"] for row in rows.values() for item in row["replies"]}
    for row in rows.values():
        if row["id"] not in attached and row not in roots:
            roots.append(row)
    for row in rows.values():
        row["replies"].sort(key=lambda item: item["createdAt"])
    roots.sort(key=lambda item: item["createdAt"], reverse=True)
    return roots


def _count(value: Any) -> int:
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


def apply_translations(rows: list[dict[str, Any]], translated: dict[str, str]) -> None:
    """把译文写进评论。没有译文的保持原文，并照样处理回复。"""
    for row in rows:
        text = translated.get(row["id"])
        if text and text != row["body"]:
            row["translation"] = text
        apply_translations(row["replies"], translated)


def pending(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """找出还没有缓存译文的评论，顶层和回复都算。"""
    found = []
    for row in rows:
        if row["id"] not in _translations:
            found.append(row)
        found.extend(pending(row["replies"]))
    return found


async def translate(rows: list[dict[str, Any]]) -> dict[str, str]:
    """翻译还没有缓存的评论。多条合并成一次请求，单批失败不影响其余。"""
    missing = pending(rows)
    batches: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    size = 0
    for row in missing:
        if current and size + len(row["body"]) > BATCH_CHARS:
            batches.append(current)
            current, size = [], 0
        current.append(row)
        size += len(row["body"])
    if current:
        batches.append(current)
    translated: dict[str, str] = {}
    for index in range(0, len(batches), TRANSLATE_CONCURRENCY):
        chunk = batches[index : index + TRANSLATE_CONCURRENCY]
        results = await asyncio.gather(
            *(_translate_batch(batch) for batch in chunk),
            return_exceptions=True,
        )
        for result in results:
            if isinstance(result, dict):
                translated.update(result)
    return translated


async def _translate_batch(batch: list[dict[str, Any]]) -> dict[str, str]:
    joined = SEPARATOR.join(row["body"].replace(SEPARATOR, "\n") for row in batch)
    result = await get_json(
        TRANSLATE_URL,
        {"client": "dict-chrome-ex", "sl": "auto", "tl": "zh-CN", "q": joined},
    )
    text = _translated_text(result)
    if text is None:
        return {}
    parts = text.split(SEPARATOR)
    # 翻译偶尔会吞掉分隔符，整批对不上就拆成单条重试，不让一条拖垮整批。
    if len(parts) != len(batch):
        if len(batch) == 1:
            return {}
        results = await asyncio.gather(
            *(_translate_batch([row]) for row in batch),
            return_exceptions=True,
        )
        done = {}
        for result in results:
            if isinstance(result, dict):
                done.update(result)
        return done
    done = {}
    for row, part in zip(batch, parts):
        cleaned = part.strip()
        if not cleaned:
            continue
        # 原文已是中文、或只有数字和表情时，接口原样返回。
        # 照样缓存，避免每次刷新都重试；前端发现译文与原文相同就不重复显示。
        done[row["id"]] = cleaned
        _translations[row["id"]] = cleaned
    return done


def _translated_text(result: Any) -> str | None:
    """接口返回 [["译文", "语言"]]，单条和多条都是这个形状。"""
    if (
        isinstance(result, list)
        and result
        and isinstance(result[0], list)
        and result[0]
        and isinstance(result[0][0], str)
    ):
        return result[0][0]
    return None


async def fetch(event_id: str, locale: str, pages: int = 5) -> dict[str, Any]:
    """取一个事件的评论。英文界面不翻译。"""
    settings = get_settings()
    # Gamma 对超出范围的 offset 返回 422，而不是空列表，所以逐页取、遇 422 停。
    # 单页实测上限约 260 条，这里每页按 200 取，最多 pages 页。
    raw: list[dict[str, Any]] = []
    for page_index in range(pages):
        try:
            page = await get_json(
                f"{settings.gamma_url}/comments",
                {
                    "parent_entity_type": "Event",
                    "parent_entity_id": event_id,
                    "limit": 200,
                    "offset": page_index * 200,
                    "order": "createdAt",
                    "ascending": "false",
                },
            )
        except Exception as error:
            if getattr(getattr(error, "response", None), "status_code", None) == 422:
                break
            raise
        if not isinstance(page, list) or not page:
            break
        raw.extend(page)
        if len(page) < 200:
            break
    rows = normalize(raw)
    if locale != "en":
        # 先取新译文，再把缓存里已有的一起写上。缓存命中的不会重新翻译。
        fresh = await translate(rows)
        apply_translations(rows, {**_translations, **fresh})
    return {"comments": rows, "translated": locale != "en"}


def cache_size() -> int:
    return len(_translations)


def remember(comment_id: str, text: str) -> None:
    """测试用：预置一条译文缓存。"""
    _translations[comment_id] = text


def clear_cache() -> None:
    """测试用：清空译文缓存。"""
    _translations.clear()


