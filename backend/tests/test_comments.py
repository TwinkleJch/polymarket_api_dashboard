"""评论整理与翻译缓存。不访问外网。"""

import unittest

from app import comments


def raw(comment_id, body, **extra):
    item = {
        "id": comment_id,
        "body": body,
        "parentEntityType": "Event",
        "parentEntityID": 45915,
        "userAddress": "0x" + "a" * 40,
        "createdAt": extra.pop("createdAt", "2026-10-13T01:00:00Z"),
        "profile": {"name": extra.pop("author", "某人"), "pseudonym": "x"},
        "reactionCount": extra.pop("reactions", 0),
    }
    item.update(extra)
    return item


class NormalizeTest(unittest.TestCase):
    def test_reply_hangs_under_its_parent_and_roots_sort_newest_first(self):
        rows = comments.normalize(
            [
                raw("2", "较早的一条", createdAt="2026-10-13T01:00:00Z"),
                raw("3", "回复", parentCommentID="2", createdAt="2026-10-13T03:00:00Z"),
                raw("1", "较新的一条", createdAt="2026-10-13T02:00:00Z", reactions=4),
            ]
        )
        self.assertEqual([row["id"] for row in rows], ["1", "2"])
        self.assertEqual(rows[0]["reactions"], 4)
        self.assertEqual(rows[0]["author"], "某人")
        self.assertEqual([reply["id"] for reply in rows[1]["replies"]], ["3"])

    def test_reply_to_a_missing_parent_stays_visible(self):
        rows = comments.normalize([raw("9", "孤儿回复", parentCommentID="8")])
        self.assertEqual([row["id"] for row in rows], ["9"])

    def test_bad_rows_are_dropped(self):
        rows = comments.normalize(
            [
                {"id": "abc", "body": "标识不是数字"},
                {"id": "5", "body": None},
                raw("6", "正常"),
            ]
        )
        self.assertEqual([row["id"] for row in rows], ["6"])

    def test_replies_sort_oldest_first(self):
        rows = comments.normalize(
            [
                raw("1", "顶层", createdAt="2026-10-13T01:00:00Z"),
                raw("3", "后回复", parentCommentID="1", createdAt="2026-10-13T03:00:00Z"),
                raw("2", "先回复", parentCommentID="1", createdAt="2026-10-13T02:00:00Z"),
            ]
        )
        self.assertEqual([reply["id"] for reply in rows[0]["replies"]], ["2", "3"])


class TranslationTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        comments.clear_cache()

    def test_cached_text_is_reused_without_translating_again(self):
        comments.remember("6", "已经译过")
        rows = comments.normalize([raw("6", "original text")])
        self.assertEqual(comments.pending(rows), [])

    async def test_translation_is_stored_by_comment_id(self):
        calls = []

        async def fake_get_json(url, params=None):
            calls.append(params["q"])
            # 翻译按分隔符逐段返回，分隔符本身原样保留。
            parts = params["q"].split(comments.SEPARATOR)
            return [[comments.SEPARATOR.join("译:" + part for part in parts), "en"]]

        original = comments.get_json
        comments.get_json = fake_get_json
        try:
            rows = comments.normalize([raw("1", "first"), raw("2", "second")])
            translated = await comments.translate(rows)
        finally:
            comments.get_json = original
        self.assertEqual(translated, {"1": "译:first", "2": "译:second"})
        self.assertEqual(comments.cache_size(), 2)
        # 两条短评论合并成一次请求。
        self.assertEqual(len(calls), 1)
        self.assertIn(comments.SEPARATOR, calls[0])
        # 第二次同样的评论不再请求翻译。
        again = await comments.translate(rows)
        self.assertEqual(again, {})
        self.assertEqual(len(calls), 1)

    async def test_one_failure_does_not_drop_the_rest(self):
        async def fake_get_json(url, params=None):
            # 合并请求对不上条数，拆开后只有第二条失败。
            if comments.SEPARATOR in params["q"]:
                return [["只回来一段", "en"]]
            if params["q"] == "second":
                raise RuntimeError("翻译接口暂时不可用")
            return [["第一条", "en"]]

        original = comments.get_json
        comments.get_json = fake_get_json
        try:
            rows = comments.normalize([raw("1", "first"), raw("2", "second")])
            translated = await comments.translate(rows)
        finally:
            comments.get_json = original
        self.assertEqual(translated, {"1": "第一条"})
        self.assertEqual(comments.cache_size(), 1)

if __name__ == "__main__":
    unittest.main()
