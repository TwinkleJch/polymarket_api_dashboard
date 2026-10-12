import test from "node:test";
import assert from "node:assert/strict";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import {
  parseNavigation,
  discoveryQuery,
  localizeRows,
  searchDiscovery,
} from "../src/core/discovery.js";

test("官网导航保留顺序、当前专题和中文标签，并映射市场分类", () => {
  const html = [
    '<a data-slot="nav-tab-item" href="/zh"><span>热门</span></a>',
    '<a data-slot="nav-tab-item" href="/zh/combos">组合</a>',
    '<a data-slot="nav-tab-item" href="/zh/new">最新</a>',
    '<a data-slot="nav-tab-item" href="/zh/sports/live">体育</a>',
    '<a data-slot="nav-tab-item" href="/zh/iran">伊朗</a>',
    '<a data-slot="nav-tab-item" href="/zh/mentions">提及</a>',
    '<a data-slot="nav-tab-item" href="/zh/pop-culture/art">艺术</a>',
    '<a href="/zh/fake">非导航</a>',
    '<a data-slot="nav-tab-item" href="https://other.example">外部</a>',
  ].join("");
  assert.deepEqual(
    parseNavigation(html, "zh").map((x) => [x.slug, x.label]),
    [
      ["all", "热门"],
      ["new", "最新"],
      ["sports", "体育"],
      ["iran", "伊朗"],
      ["mention-markets", "提及"],
      ["art", "艺术"],
    ],
  );
});
test("最新使用上线时间与官网排除标签，游标和周期互不混淆", () => {
  const q = discoveryQuery({
    locale: "zh",
    category: "new",
    order: "volume",
    limit: 24,
    cursor: "cursor/a=",
  });
  assert.equal(q.get("order"), "startDate");
  assert.equal(q.get("ascending"), "false");
  assert.equal(q.get("locale"), "zh");
  assert.equal(q.get("after_cursor"), "cursor/a=");
  assert.deepEqual(q.getAll("exclude_tag_id"), ["101757", "100639", "102169"]);
  const daily = discoveryQuery({
    locale: "en",
    category: "new",
    tag: "bitcoin",
    recurrence: "daily",
    limit: 24,
  });
  assert.equal(daily.get("recurrence"), "daily");
  assert.equal(daily.get("tag_slug"), "bitcoin");
  assert.deepEqual(daily.getAll("exclude_tag_id"), []);
  const category = discoveryQuery({
    locale: "zh",
    category: "politics",
    limit: 24,
  });
  assert.equal(category.get("tag_slug"), "politics");
  assert.equal(category.get("order"), "volume24hr");
  const deadline = discoveryQuery({
    locale: "zh",
    category: "all",
    limit: 24,
    endDateMax: "2026-11-01T00:00:00Z",
  });
  assert.equal(deadline.get("end_date_max"), "2026-11-01T00:00:00Z");
  assert.equal(category.get("end_date_max"), null);
});
test("中文搜索使用官网检索，建议接口不会伪造下一页", async () => {
  const old = getGlobalDispatcher(),
    mock = new MockAgent();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  try {
    mock
      .get("https://polymarket.com")
      .intercept({
        path: "/api/search-autocomplete",
        method: "POST",
        body: JSON.stringify({ query: "比特币", locale: "zh" }),
      })
      .reply(200, {
        events: [
          { id: "1", title: "比特币价格", slug: "btc" },
          { id: "2", closed: true },
        ],
        pagination: { hasMore: true, totalResults: 500 },
      });
    const result = await searchDiscovery("比特币", "zh", 1);
    assert.deepEqual(
      result.events.map((e) => e.title),
      ["比特币价格"],
    );
    assert.equal(result.pagination?.hasMore, false);
    mock.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(old);
    await mock.close();
  }
});
test("账户中文名称补全不改变持仓标识、股数与金额", async () => {
  const old = getGlobalDispatcher(),
    mock = new MockAgent();
  mock.disableNetConnect();
  setGlobalDispatcher(mock);
  try {
    mock
      .get("https://gamma-api.polymarket.com")
      .intercept({ path: /^\/events\/keyset\?/, method: "GET" })
      .reply(200, {
        events: [
          {
            slug: "test-localization",
            title: "中文市场",
            markets: [{ conditionId: "condition" }],
          },
        ],
      });
    const row = {
      eventSlug: "test-localization",
      title: "English market",
      conditionId: "condition",
      tokenId: "123",
      size: 42.5,
      value: 21.25,
      outcome: "Yes",
    };
    const [translated] = await localizeRows([row], "zh");
    assert.deepEqual(translated, { ...row, title: "中文市场" });
    assert.deepEqual(await localizeRows([row], "en"), [row]);
    mock.assertNoPendingInterceptors();
  } finally {
    setGlobalDispatcher(old);
    await mock.close();
  }
});
