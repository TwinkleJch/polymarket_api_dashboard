"""订单记录。用临时目录，不访问外网，也不签名。"""

import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from app.journal import JOURNAL_LIMIT, Journal, JournalUnavailable, OrderUnknown
from app import trading


def place(name: str) -> Path:
    return Path(tempfile.mkdtemp()) / name


class JournalTest(unittest.TestCase):
    def test_missing_file_starts_empty(self):
        journal = Journal(place("order-journal.json"))
        self.assertEqual(journal.unresolved(), [])

    def test_reserve_hits_disk_before_returning(self):
        path = place("order-journal.json")
        journal = Journal(path)
        journal.reserve("a" * 32)
        saved = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(saved["a" * 32]["state"], "pending")

    def test_failed_write_does_not_keep_the_reservation(self):
        journal = Journal(place("order-journal.json"))

        def fail() -> None:
            raise JournalUnavailable("订单记录无法写入，交易已暂停")

        journal._write = fail  # type: ignore[method-assign]
        with self.assertRaises(JournalUnavailable):
            journal.reserve("a" * 32)
        # 落盘没成功，这笔不能算提交过，否则重试会被误判成重复下单。
        self.assertIsNone(journal.get("a" * 32))

    def test_confirming_twice_returns_the_first_result(self):
        journal = Journal(place("order-journal.json"))
        journal.reserve("a" * 32)
        journal.finish("a" * 32, {"ok": True, "orderId": "1"})
        self.assertEqual(journal.get("a" * 32), {"ok": True, "orderId": "1"})
        with self.assertRaises(OrderUnknown):
            journal.reserve("a" * 32)

    def test_unknown_result_rejects_another_submit(self):
        journal = Journal(place("order-journal.json"))
        journal.reserve("a" * 32)
        journal.unknown("a" * 32)
        with self.assertRaises(OrderUnknown):
            journal.get("a" * 32)

    def test_restart_turns_pending_into_unknown(self):
        path = place("order-journal.json")
        first = Journal(path)
        first.reserve("a" * 32)
        first.finish("b" * 32, {"ok": False, "message": "余额不足"})
        restarted = Journal(path)
        with self.assertRaises(OrderUnknown):
            restarted.get("a" * 32)
        self.assertEqual(restarted.get("b" * 32)["message"], "余额不足")
        self.assertEqual([item["id"] for item in restarted.unresolved()], ["a" * 32])

    def test_corrupt_file_refuses_to_load(self):
        path = place("order-journal.json")
        path.write_text("{", encoding="utf-8")
        with self.assertRaises(JournalUnavailable):
            Journal(path)

    def test_tampered_entry_refuses_to_load(self):
        path = place("order-journal.json")
        path.write_text(json.dumps({"a": {"state": "done", "at": 1}}), encoding="utf-8")
        with self.assertRaises(JournalUnavailable):
            Journal(path)

    def test_acknowledge_closes_the_request_for_good(self):
        path = place("order-journal.json")
        journal = Journal(path)
        journal.reserve("a" * 32)
        journal.unknown("a" * 32)
        journal.acknowledge("a" * 32)
        self.assertEqual(journal.unresolved(), [])
        result = journal.get("a" * 32)
        self.assertEqual(result["code"], "reviewed_unknown")
        self.assertFalse(result["ok"])
        with self.assertRaises(OrderUnknown):
            journal.acknowledge("a" * 32)
        # 重启之后仍然是关闭的，不会回到待核对。
        self.assertEqual(Journal(path).unresolved(), [])

    def test_full_journal_refuses_new_entries(self):
        journal = Journal(place("order-journal.json"))
        journal._entries = {str(i): {"state": "finished", "result": {}, "at": 0} for i in range(JOURNAL_LIMIT)}
        with self.assertRaises(JournalUnavailable):
            journal.reserve("new")


class ConfirmTest(unittest.IsolatedAsyncioTestCase):
    """confirm 的提交次数。签名客户端换成计数器，不连交易所。"""

    def setUp(self):
        self.journal = Journal(place("order-journal.json"))
        self.submitted = 0
        trading._previews.clear()
        trading._previews["a" * 32] = {"draft": {"kind": "limit"}, "expiresAt": time.time() + 30}

        async def count(client, draft):
            self.submitted += 1
            return {"ok": True, "orderId": "1"}

        self._patches = [
            patch.object(trading, "journal", lambda: self.journal),
            patch.object(trading, "_open", return_value=None),
            patch.object(trading, "_submit", count),
        ]
        for item in self._patches:
            item.start()

    def tearDown(self):
        for item in self._patches:
            item.stop()
        trading._previews.clear()

    async def test_a_failed_reservation_never_submits(self):
        def fail() -> None:
            raise JournalUnavailable("订单记录无法写入，交易已暂停")

        self.journal._write = fail  # type: ignore[method-assign]
        with self.assertRaises(JournalUnavailable):
            await trading.confirm({"id": "a" * 32})
        self.assertEqual(self.submitted, 0)
        self.assertIsNone(self.journal.get("a" * 32))

    async def test_confirming_twice_submits_once(self):
        first = await trading.confirm({"id": "a" * 32})
        second = await trading.confirm({"id": "a" * 32})
        self.assertEqual(self.submitted, 1)
        self.assertEqual(second, first)
        self.assertEqual(second["orderId"], "1")

    async def test_a_failed_submit_is_recorded_as_unknown(self):
        async def explode(client, draft):
            self.submitted += 1
            raise TimeoutError("交易所没有回应")

        with patch.object(trading, "_submit", explode):
            with self.assertRaises(TimeoutError):
                await trading.confirm({"id": "a" * 32})
        self.assertEqual(self.submitted, 1)
        with self.assertRaises(OrderUnknown):
            await trading.confirm({"id": "a" * 32})
        # 第二次被记录拦住，没有再向交易所发一次。
        self.assertEqual(self.submitted, 1)

    async def test_a_definite_rejection_is_finished_with_the_reason(self):
        from polymarket.errors import RequestRejectedError

        async def reject(client, draft):
            self.submitted += 1
            raise RequestRejectedError(
                "invalid amount for a marketable BUY order ($0.99), min size: 1",
                status=400,
            )

        with patch.object(trading, "_submit", reject):
            result = await trading.confirm({"id": "a" * 32})
        self.assertFalse(result["ok"])
        self.assertIn("min size: 1", result["message"])
        # 交易所明确拒绝，这笔已有定论，不能当成结果不明锁住后续下单。
        self.assertEqual(self.journal.unresolved(), [])
        self.assertEqual(self.journal.get("a" * 32), result)


if __name__ == "__main__":
    unittest.main()
