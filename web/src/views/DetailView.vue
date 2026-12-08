<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { api, post } from "../api";
import CommentList from "../components/CommentList.vue";
import DialogShell from "../components/DialogShell.vue";
import OutcomeTag from "../components/OutcomeTag.vue";
import OrderBook from "../components/OrderBook.vue";
import OrderTicket from "../components/OrderTicket.vue";
import PositionTable from "../components/PositionTable.vue";
import PriceChart from "../components/PriceChart.vue";
import { arr, cents, compact, date, marketLabel, money, number, outcomeLabel, pct, safeUrl } from "../format";
import { usePolling } from "../polling";
import { account, loadAccount, loadActivity, loadOrders, orderTitle } from "../stores/account";
import { detail, loadHistory, loadSnapshot, openEvent, selectMarket } from "../stores/detail";
import { connectTrading, session, toast } from "../stores/session";
import type { Market, Order, SeriesEvent } from "../types";
import { subscribe } from "../stream";

const route = useRoute();
const router = useRouter();
const filter = ref("");
const hover = ref("");
const refreshedAt = ref("");
const ticket = ref<{ fillPrice: (price: number) => void } | null>(null);
const seriesNav = ref<HTMLElement | null>(null);
const cancelOpen = ref(false);
const cancelTargets = ref<Order[]>([]);
const cancelError = ref("");
const cancelling = ref(false);

const slug = computed(() => {
  try {
    return decodeURIComponent(String(route.params.slug ?? ""));
  } catch {
    return "";
  }
});

watch(
  () => [slug.value, route.query.market, route.query.token],
  () => {
    if (!slug.value) {
      detail.error = "事件地址无效";
      return;
    }
    void openEvent(slug.value, stringQuery("market"), stringQuery("token"));
  },
  { immediate: true },
);

// 订阅跟着路由走：token 变了就订新的，组件卸载由路由守卫退订。
watch(
  () => detail.token,
  (token) => subscribe(token),
);

// 系列标签放不下时横向滚动，把当前这个带到中间。只动标签条，不动页面。
watch(
  () => [detail.series.length, slug.value],
  async () => {
    await nextTick();
    const nav = seriesNav.value;
    const link = nav?.querySelector<HTMLElement>("a.selected");
    if (!nav || !link) return;
    const navRect = nav.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    nav.scrollLeft += linkRect.left - navRect.left - (nav.clientWidth - linkRect.width) / 2;
  },
);

function stringQuery(name: string): string | null {
  const value = route.query[name];
  return typeof value === "string" ? value : null;
}

/** 已结束的收进「过去」下拉，当前这个即使已结束也单独留一个标签。 */
const seriesTabs = computed(() => detail.series.filter((item) => !item.closed || item.slug === slug.value));
const pastSeries = computed(() =>
  detail.series
    .filter((item) => item.closed && item.slug !== slug.value)
    .slice()
    .reverse(),
);

/** 同一天结束好几场时（票房系列常见），日期分不出来，改用标题。 */
const seriesLabels = computed(() => {
  const counts = new Map<string, number>();
  for (const item of detail.series) {
    const label = expiryLabel(item);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const item of detail.series) {
    const label = expiryLabel(item);
    labels.set(item.id || item.slug, (counts.get(label) ?? 0) > 1 ? item.title : label);
  }
  return labels;
});

function seriesLabel(item: SeriesEvent): string {
  return seriesLabels.value.get(item.id || item.slug) ?? expiryLabel(item);
}

const openMarkets = computed(() =>
  (detail.event?.markets ?? [])
    .filter((market) => !market.closed && !market.archived && market.active !== false)
    .slice()
    .sort((a, b) => {
      const left = Date.parse(a.endDate ?? "");
      const right = Date.parse(b.endDate ?? "");
      return (Number.isNaN(left) ? Infinity : left) - (Number.isNaN(right) ? Infinity : right);
    }),
);

const visibleMarkets = computed(() =>
  openMarkets.value.filter((market) => label(market).toLowerCase().includes(filter.value.trim().toLowerCase())),
);

function label(market: Market): string {
  return marketLabel(market, (detail.event?.markets?.length ?? 0) === 1, detail.event?.title);
}

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

const EXPIRY = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "numeric",
  day: "numeric",
});

const expiryParts = (value: Date): Record<string, string> =>
  Object.fromEntries(EXPIRY.formatToParts(value).map((part) => [part.type, part.value]));

/** 不是今年才带年份，和官网的系列标签一样。 */
function yearSuffix(year: string): string {
  return year === expiryParts(new Date()).year ? "" : ", " + year;
}

/** 截止日取标题里的日期。有的标题只写年份或「年底」，退回纽约时间的结束日。 */
function expiryLabel(item: SeriesEvent): string {
  const zh = item.title.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (zh) return Number(zh[2]) + "月" + Number(zh[3]) + "日" + yearSuffix(zh[1]);
  const en = item.title.match(/([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/);
  if (en && MONTHS.includes(en[1].toLowerCase())) {
    return (MONTHS.indexOf(en[1].toLowerCase()) + 1) + "月" + Number(en[2]) + "日" + yearSuffix(en[3]);
  }
  const at = new Date(item.endDate ?? "");
  if (Number.isNaN(at.getTime())) return "日期未知";
  const parts = expiryParts(at);
  return parts.month + "月" + parts.day + "日" + yearSuffix(parts.year);
}

function closePastMenu(event: MouseEvent): void {
  const details = (event.currentTarget as HTMLElement | null)?.closest("details");
  if (details) details.open = false;
}

function choose(market: Market, token?: string): void {
  const params = new URLSearchParams();
  params.set("market", market.id);
  if (token) params.set("token", token);
  // 走路由而不是直接改地址，滚动位置才由 scrollBehavior 保住。
  void router.replace({ path: "/event/" + encodeURIComponent(detail.event?.slug ?? ""), query: Object.fromEntries(params) });
  selectMarket(market, token ?? null);
}

const outcomes = computed(() => arr(detail.market?.outcomes));
const tokens = computed(() => arr(detail.market?.clobTokenIds));
const priceIndex = computed(() => tokens.value.indexOf(detail.token));
const shownPrice = computed(() => detail.book?.mid ?? detail.book?.lastTradePrice ?? arr(detail.market?.outcomePrices ?? [])[priceIndex.value]);
const source = computed(() => safeUrl(detail.market?.resolutionSource));
const icon = computed(() => safeUrl(detail.event?.icon || detail.event?.image));

const bookStatus = computed(() => {
  const book = detail.book;
  if (!book) return { text: "等待行情", pending: true };
  const live = book.source === "stream";
  const age = Math.floor((Date.now() - (book.updatedAt ?? 0)) / 1000);
  return { text: (live ? "实时" : "快照") + " · " + age + " 秒前", pending: !live || age > 60 };
});

const marketPositions = computed(() => account.positions.filter((item) => item.conditionId === detail.market?.conditionId));
const marketOrders = computed(() => account.orders.filter((item) => item.conditionId === detail.market?.conditionId));
const marketActivity = computed(() =>
  account.activity.filter((item) => item.type !== "YIELD" && item.conditionId && item.conditionId === detail.market?.conditionId),
);

const marketOrderColumns = [
  { title: "市场", key: "market" },
  { title: "方向", key: "side", width: 64 },
  { title: "价格", key: "price", width: 72 },
  { title: "数量 / 已成交", key: "size", width: 120 },
  { title: "类型", key: "orderType", dataIndex: "orderType", width: 64 },
  { title: "下单时间", key: "createdAt", width: 150 },
  { title: "失效时间", key: "expiresAt", width: 150 },
  { title: "操作", key: "action", width: 72 },
];

const marketActivityColumns = [
  { title: "时间", key: "time", width: 140 },
  { title: "类型", key: "type", dataIndex: "type", width: 110 },
  { title: "结果", key: "outcome", width: 90 },
  { title: "数量", key: "size", width: 120 },
  { title: "均价", key: "price", width: 100 },
  { title: "金额", key: "usdcSize", width: 120 },
];

const INTERVALS = [
  ["1h", "1H"],
  ["6h", "6H"],
  ["1d", "1D"],
  ["1w", "1W"],
  ["1m", "1M"],
  ["max", "全部"],
];

function activityKey(record: { timestamp: number; type: string }): string {
  return record.type + "|" + record.timestamp;
}

async function openOrder(order: Order): Promise<void> {
  try {
    const markets = await api<Market[]>("/api/market?conditionId=" + encodeURIComponent(order.conditionId));
    const market = Array.isArray(markets) ? markets[0] : undefined;
    const slug = market?.events?.[0]?.slug;
    if (slug && market) {
      const params = new URLSearchParams({ market: market.id, token: order.tokenId });
      await router.push("/event/" + encodeURIComponent(slug) + "?" + params);
    } else toast("这个挂单缺少事件关联，请按市场名称搜索");
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error));
  }
}

function askCancel(orders: Order[]): void {
  if (!orders.length) {
    toast("没有可撤销的挂单");
    return;
  }
  cancelTargets.value = orders;
  cancelError.value = "";
  cancelOpen.value = true;
}

async function confirmCancel(): Promise<void> {
  cancelling.value = true;
  cancelError.value = "";
  try {
    const result = await post<{ canceled?: string[]; notCanceled?: Record<string, unknown>; not_canceled?: Record<string, unknown> }>(
      "cancel",
      { ids: cancelTargets.value.map((order) => order.id) },
    );
    const failed = Object.keys(result.notCanceled ?? result.not_canceled ?? {}).length;
    toast("已撤销 " + (result.canceled?.length ?? 0) + " 笔" + (failed ? "，" + failed + " 笔未撤销" : ""));
    cancelOpen.value = false;
    void connectTrading(false).catch(() => undefined);
    refresh();
  } catch (error) {
    cancelError.value = error instanceof Error ? error.message : String(error);
  } finally {
    cancelling.value = false;
  }
}

function refresh(): void {
  void Promise.all([loadAccount(), loadOrders(Boolean(session.trading?.connected)), loadActivity(true)]).then(() => {
    refreshedAt.value = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  });
}

function pickPrice(price: number): void {
  ticket.value?.fillPrice(price);
}

usePolling(10000, () => true, () => {
  void loadOrders(Boolean(session.trading?.connected));
  if (detail.market?.conditionId) void loadActivity(true);
});
usePolling(30000, () => true, () => {
  if (detail.token) {
    void loadSnapshot(detail.token);
    void loadHistory(true);
  }
  void loadAccount();
});

watch(
  () => detail.event?.id,
  (id) => {
    if (id) refresh();
  },
);
</script>

<template>
  <section class="view">
    <div class="detail-top">
      <router-link to="/" class="back">← 返回首页</router-link>
    </div>

    <div v-if="detail.loading" class="loading">正在获取数据…</div>
    <div v-else-if="detail.event" class="event-heading">
      <img v-if="icon" class="market-thumb" :src="icon" alt="" @error="($event.target as HTMLImageElement).hidden = true" />
      <span v-else class="market-thumb" aria-hidden="true"></span>
      <div>
        <h1>{{ detail.event.title }}</h1>
        <div class="event-meta">
          <span>24h ${{ compact(detail.event.volume24hr ?? 0) }}</span>
          <span>流动性 ${{ compact(detail.event.liquidity ?? 0) }}</span>
          <span>{{ detail.event.endDate ? "结束 " + date(detail.event.endDate) : "未指定结束时间" }}</span>
          <a
            :href="'https://polymarket.com' + (session.locale === 'zh' ? '/zh/event/' : '/event/') + encodeURIComponent(detail.event.slug)"
            target="_blank"
            rel="noopener noreferrer"
          >官网 ↗</a>
        </div>
      </div>
    </div>
    <div v-if="detail.series.length > 1 || detail.seriesError" class="series-bar">
      <details v-if="pastSeries.length" class="series-past">
        <summary>过去 {{ pastSeries.length }}</summary>
        <div class="series-past-list">
          <router-link
            v-for="item in pastSeries"
            :key="item.id"
            :to="'/event/' + encodeURIComponent(item.slug)"
            :title="item.title"
            @click="closePastMenu"
          >
            <span>{{ seriesLabel(item) }}</span>
            <small>已结束</small>
          </router-link>
        </div>
      </details>
      <nav ref="seriesNav" class="series-tabs" aria-label="同一事件的其他到期日">
        <router-link
          v-for="item in seriesTabs"
          :key="item.id"
          :to="'/event/' + encodeURIComponent(item.slug)"
          :class="{ selected: item.slug === slug }"
          :title="item.title"
        >
          <span>{{ seriesLabel(item) }}</span>
          <small v-if="item.closed">已结束</small>
          <small v-else-if="typeof item.price === 'number'">{{ pct(item.price) }}</small>
        </router-link>
        <span v-if="detail.seriesError" class="muted series-error">{{ detail.seriesError }}</span>
      </nav>
    </div>
    <div v-if="detail.error" class="error">{{ detail.error }}</div>

    <div class="terminal-layout">
      <aside class="outcomes-pane">
        <div class="pane-title">
          <h2>事件结果</h2>
          <span class="muted">{{ openMarkets.length }}</span>
        </div>
        <input v-model="filter" type="search" placeholder="筛选事件中的市场" aria-label="筛选事件中的市场" />
        <div>
          <button
            v-for="market in visibleMarkets"
            :key="market.id"
            :class="'market-outcome' + (market.id === detail.market?.id ? ' selected' : '')"
            @click="choose(market)"
          >
            <span>{{ label(market) }}{{ market.closed ? " · 已结束" : "" }}</span>
            <span class="num">{{ pct(arr(market.outcomePrices)[0]) }}</span>
          </button>
        </div>
      </aside>

      <div class="analysis-pane">
        <section class="chart-pane">
          <div class="pane-title">
            <div>
              <h2>{{ detail.market ? label(detail.market) : "选择市场" }}</h2>
              <div class="selected-price">
                {{ pct(shownPrice) }}<small>{{ outcomeLabel(detail.outcome, session.locale) }}</small>
              </div>
            </div>
            <div class="segmented">
              <button
                v-for="(outcome, index) in outcomes"
                :key="tokens[index]"
                :class="{ selected: tokens[index] === detail.token }"
                @click="detail.market && choose(detail.market, tokens[index])"
              >
                {{ outcomeLabel(outcome, session.locale) }}
              </button>
            </div>
          </div>
          <div class="chart-toolbar">
            <div class="intervals">
              <button
                v-for="[value, text] in INTERVALS"
                :key="value"
                :class="{ selected: detail.interval === value }"
                @click="detail.interval = value!; loadHistory()"
              >
                {{ text }}
              </button>
            </div>
            <span class="muted">{{ hover }}</span>
          </div>
          <div class="chart">
            <PriceChart v-model:hover="hover" :points="detail.history" :outcome="outcomeLabel(detail.outcome, session.locale)" :error="detail.historyError" />
          </div>
        </section>

        <section class="book-pane">
          <div class="pane-title">
            <h2>订单簿</h2>
            <span :class="'muted' + (bookStatus.pending ? ' pending' : '')">{{ bookStatus.text }}</span>
          </div>
          <OrderBook v-if="!detail.market?.closed" :book="detail.book" :error="detail.error" @pick="pickPrice" />
          <div v-else class="empty">市场已结束，盘口已关闭</div>
        </section>

        <details class="rules">
          <summary>市场规则与结算依据</summary>
          <p>{{ detail.market?.description || detail.event?.description || "暂无规则说明" }}</p>
          <a v-if="source" :href="source" target="_blank" rel="noopener noreferrer">查看结算来源 ↗</a>
        </details>
      </div>

      <aside class="ticket-pane">
        <OrderTicket ref="ticket" @submitted="refresh" />
      </aside>
    </div>

    <section class="workspace-account">
      <div class="pane-title">
        <h2>当前市场 · 持仓与挂单</h2>
        <button class="quiet" @click="refresh">刷新<span class="refresh-time">{{ refreshedAt }}</span></button>
      </div>
      <PositionTable :positions="marketPositions" :error="account.error" empty-text="这个市场暂无持仓" />
      <div class="pane-title">
        <h2>当前市场 · 挂单</h2>
        <button class="quiet danger" @click="askCancel(marketOrders)">全部撤单</button>
      </div>
      <div v-if="account.ordersError" class="error">{{ account.ordersError }}</div>
      <a-table
        v-else
        :columns="marketOrderColumns"
        :data-source="marketOrders"
        :pagination="false"
        :locale="{ emptyText: '暂无挂单' }"
        row-key="id"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'market'">
            <span class="position-market">
              <OutcomeTag :outcome="record.outcome" />
              <a href="#order" @click.prevent="openOrder(record)">{{ orderTitle(record) || "—" }}</a>
            </span>
          </template>
          <template v-else-if="column.key === 'side'">
            <span :class="record.side === 'BUY' ? 'up' : 'down'">{{ record.side === "BUY" ? "买入" : "卖出" }}</span>
          </template>
          <template v-else-if="column.key === 'price'">{{ cents(record.price) }}</template>
          <template v-else-if="column.key === 'size'">{{ number(record.originalSize) }} / {{ number(record.sizeMatched) }}</template>
          <template v-else-if="column.key === 'createdAt'">{{ date(record.createdAt) }}</template>
          <template v-else-if="column.key === 'expiresAt'">{{ record.orderType === "GTC" || !record.expiresAt ? "—" : date(record.expiresAt) }}</template>
          <template v-else-if="column.key === 'action'">
            <button class="danger" @click="askCancel([record])">撤单</button>
          </template>
        </template>
      </a-table>
      <div class="pane-title"><h2>当前市场 · 账户活动</h2></div>
      <a-table
        :columns="marketActivityColumns"
        :data-source="marketActivity"
        :pagination="false"
        :locale="{ emptyText: '这个市场暂无账户活动' }"
        :row-key="activityKey"
        size="small"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'time'">{{ date(record.timestamp) }}</template>
          <template v-else-if="column.key === 'outcome'"><OutcomeTag :outcome="record.outcome" /></template>
          <template v-else-if="column.key === 'size'">{{ number(record.size) }}</template>
          <template v-else-if="column.key === 'price'">{{ record.price ? cents(record.price) : "—" }}</template>
          <template v-else-if="column.key === 'usdcSize'">{{ money(record.usdcSize) }}</template>
        </template>
      </a-table>
    </section>

    <section class="workspace-account">
      <div class="pane-title">
        <h2>评论</h2>
        <span class="muted">{{ detail.comments?.length ? detail.comments.reduce((sum, row) => sum + 1 + (row.replies?.length ?? 0), 0) + " 条" : "" }}</span>
      </div>
      <div v-if="detail.commentsError" class="error">{{ detail.commentsError }}</div>
      <div v-else-if="!detail.comments" class="loading">正在获取数据…</div>
      <div v-else-if="!detail.comments.length" class="empty">这个事件还没有评论</div>
      <CommentList v-for="(comment, index) in detail.comments" v-else :key="index" :comment="comment" :translated="detail.commentsTranslated" />
    </section>

    <DialogShell v-model:open="cancelOpen" title="确认撤单">
      <p>撤销当前市场的 {{ cancelTargets.length }} 笔挂单。已成交部分不会撤回。</p>
      <p v-if="cancelError" class="error">{{ cancelError }}</p>
      <div class="dialog-actions">
        <button :disabled="cancelling" @click="cancelOpen = false">返回</button>
        <button class="primary" :disabled="cancelling" @click="confirmCancel">确认撤销 {{ cancelTargets.length }} 笔</button>
      </div>
    </DialogShell>
  </section>
</template>
