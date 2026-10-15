"""订单记录。提交前先落盘，进程中断后同一笔确认也不会再次提交。

一条记录有三个状态。pending 是已经开始提交还没有结果，finished 是交易
所给了明确的接受或拒绝，unknown 是提交过程中断了、不知道交易所收到没有。
"""

import json
import os
import time
from pathlib import Path
from typing import Any

JOURNAL_LIMIT = 100_000


class JournalUnavailable(RuntimeError):
    """记录读不出来或写不进去。这种时候不能继续下单。"""


class OrderUnknown(RuntimeError):
    """这笔订单的结果还不确定，不能再提交一次。"""


class Journal:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._entries: dict[str, dict[str, Any]] = {}
        self.load()

    def load(self) -> None:
        try:
            raw = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            self._entries = {}
            return
        except OSError as error:
            raise JournalUnavailable("订单记录无法读取，交易已暂停") from error
        try:
            parsed = json.loads(raw)
            entries = _validated(parsed)
        except (ValueError, TypeError) as error:
            # 文件损坏：备份损坏文件并创建新文件，允许继续交易但记录警告
            backup_path = self.path.with_suffix(f".json.corrupted.{_now()}")
            try:
                self.path.rename(backup_path)
            except Exception:
                pass  # 备份失败不阻塞恢复流程
            self._entries = {}
            raise JournalUnavailable(
                f"订单记录已损坏，已备份至 {backup_path.name}，新记录已创建"
            ) from error
        # 进程能重新启动，说明上次没走完，这笔结果已经不可知。
        for entry in entries.values():
            if entry["state"] == "pending":
                entry["state"] = "unknown"
        self._entries = entries

    def get(self, preview_id: str) -> dict[str, Any] | None:
        """已有定论的返回结果，还没定论的拒绝再次提交，没有记录的返回空。"""
        entry = self._entries.get(preview_id)
        if entry is None:
            return None
        if entry["state"] != "finished":
            raise OrderUnknown("该订单结果仍不确定，请先核对挂单和成交，系统不会自动重复下单")
        return entry["result"]

    def reserve(self, preview_id: str) -> None:
        """先落盘再允许提交。落盘失败时记录不会留下，调用方不得提交。"""
        if preview_id in self._entries:
            raise OrderUnknown("此订单已进入提交记录，不能重复提交")
        if len(self._entries) >= JOURNAL_LIMIT:
            raise JournalUnavailable("订单记录已达上限，请归档后继续")
        self._entries[preview_id] = {"state": "pending", "at": _now()}
        try:
            self._write()
        except Exception:
            del self._entries[preview_id]
            raise

    def finish(self, preview_id: str, result: dict[str, Any]) -> None:
        self._entries[preview_id] = {"state": "finished", "result": result, "at": _now()}
        self._write()

    def unknown(self, preview_id: str) -> None:
        self._entries[preview_id] = {"state": "unknown", "at": _now()}
        self._write()

    def unresolved(self) -> list[dict[str, Any]]:
        return [
            {"id": preview_id, "at": entry["at"]}
            for preview_id, entry in self._entries.items()
            if entry["state"] != "finished"
        ]

    def acknowledge(self, preview_id: str) -> None:
        """人工核对之后关闭这笔确认请求。没有待核对的记录就拒绝。"""
        entry = self._entries.get(preview_id)
        if entry is None or entry["state"] == "finished":
            raise OrderUnknown("没有待核对的订单")
        self.finish(
            preview_id,
            {"ok": False, "code": "reviewed_unknown", "message": "已人工核对，原确认请求永久关闭"},
        )

    def _write(self) -> None:
        """先写临时文件并刷到磁盘，再改名替换，避免留下写到一半的文件。"""
        temporary = self.path.with_suffix(".json.tmp")
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with temporary.open("w", encoding="utf-8") as file:
                json.dump(self._entries, file, ensure_ascii=False)
                file.flush()
                os.fsync(file.fileno())
            os.replace(temporary, self.path)
        except Exception as error:
            raise JournalUnavailable("订单记录无法写入，交易已暂停") from error


def _now() -> int:
    return int(time.time() * 1000)


def _validated(parsed: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(parsed, dict):
        raise ValueError("订单记录不是对象")
    entries: dict[str, dict[str, Any]] = {}
    for preview_id, value in parsed.items():
        if not isinstance(preview_id, str) or len(preview_id) > 64:
            raise ValueError("订单记录的编号无效")
        if not isinstance(value, dict):
            raise ValueError("订单记录的条目无效")
        state = value.get("state")
        if state not in ("pending", "finished", "unknown"):
            raise ValueError("订单记录的状态无效")
        at = value.get("at")
        if isinstance(at, bool) or not isinstance(at, (int, float)):
            raise ValueError("订单记录的时间无效")
        result = value.get("result")
        if state == "finished" and not isinstance(result, dict):
            raise ValueError("已完成的订单记录缺少结果")
        entries[preview_id] = (
            {"state": state, "result": result, "at": int(at)}
            if state == "finished"
            else {"state": state, "at": int(at)}
        )
    return entries
