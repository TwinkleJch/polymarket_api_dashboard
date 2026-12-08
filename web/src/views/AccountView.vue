<script setup lang="ts">
import { computed, ref } from "vue";

import { api, post } from "../api";
import DialogShell from "../components/DialogShell.vue";
import PositionTable from "../components/PositionTable.vue";
import OutcomeTag from "../components/OutcomeTag.vue";
import { cents, date, money, number, save } from "../format";
import { usePolling } from "../polling";
import { account, loadAccount, loadActivity, loadOrders, orderTitle } from "../stores/account";
import { connectTrading, session, toast } from "../stores/session";
import type { Market, Order, TradingStatus } from "../types";
import { useRouter } from "vue-router";

const orderColumns = [
  { title: "市场", key: "market", dataIndex: "market" },
  { title: "方向", key: "side", dataIndex: "side", width: 64 },
  { title: "价格", key: "price", dataIndex: "price", width: 72 },
  { title: "数量 / 已成交", key: "size", dataIndex: "size", width: 120 },
  { title: "类型", key: "orderType", dataIndex: "orderType", width: 64 },
  { title: "下单时间", key: "createdAt", dataIndex: "createdAt", width: 150 },
  { title: "失效时间", key: "expiresAt", dataIndex: "expiresAt", width: 150 },
  { title: "操作", key: "action", dataIndex: "action", width: 72 },
];

const activityColumns = [
  { title: "时间", key: "time", width: 140 },
  { title: "类型", key: "type", dataIndex: "type", width: 110 },
  { title: "市场", key: "title", dataIndex: "title" },
  { title: "结果", key: "outcome", width: 90 },
  { title: "数量", key: "size", width: 120 },
  { title: "均价", key: "price", width: 100 },
  { title: "金额", key: "usdcSize", width: 120 },
];

const router = useRouter();
const PAGE = 20;
const page = ref(0);
const history = ref<"activity" | "redeemable">("activity");
const refreshedAt = ref("");
const cancelOpen = ref(false);
const cancelTargets = ref<Order[]>([]);
const cancelError = ref("");
const cancelling = ref(false);
const acknowledgeOpen = ref(false);
const acknowledgeId = ref("");
const acknowledgeError = ref("");
const redeemOpen = ref(false);
const redeemError = ref("");
const redeeming = ref(false);

const visible = computed(() => account.activity.filter((item) => item.type !== "YIELD"));

/** 已结算但现价为 0 的是 -100%，赎回也拿不回钱，不显示。 */
const redeemableShown = computed(() => account.redeemable.filter((position) => position.currentPrice > 0));
const redeemableHidden = computed(() => account.redeemable.length - redeemableShown.value.length);
const redeemValue = computed(() =>
  redeemableShown.value.reduce((total, position) => total + Number(position.currentValue ?? 0), 0),
);
const pages = computed(() => Math.max(1, Math.ceil(visible.value.length / PAGE)));
const slice = computed(() => visible.value.slice(page.value * PAGE, (page.value + 1) * PAGE));

const summary = computed(() => {
  const sum = (key: "currentValue" | "totalCost" | "unrealizedPnl") =>
    account.positions.reduce((total, position) => total + Number(position[key] ?? 0), 0);
  return [
    ["当前持仓", account.positions.length + " 个"],
    ["持仓市值", money(sum("currentValue"))],
    ["持仓总成本", money(sum("totalCost"))],
    ["未实现盈亏", money(sum("unrealizedPnl"))],
  ];
});

function activityKey(record: { timestamp: number; conditionId?: string; type: string }): string {
  return record.type + "|" + record.timestamp + "|" + (record.conditionId ?? "");
}

function refresh(): void {
  void Promise.all([
    loadAccount(),
    loadOrders(Boolean(session.trading?.connected)),
    loadActivity(true),
  ]).then(() => {
    page.value = 0;
    refreshedAt.value = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  });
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

function askRedeem(): void {
  if (!session.trading?.connected) {
    toast("连接交易账户后才能赎回");
    return;
  }
  redeemError.value = "";
  redeemOpen.value = true;
}

async function confirmRedeem(): Promise<void> {
  redeeming.value = true;
  redeemError.value = "";
  try {
    // 每个市场一笔链上交易，确认要几十秒，给足时间。
    const result = await post<{ redeemed: { conditionId: string }[]; failed: string | null; error: string | null }>(
      "redeem",
      {},
      600000,
    );
    const count = result.redeemed.length;
    if (result.failed) {
      redeemError.value = "已赎回 " + count + " 个市场，其余失败：" + (result.error ?? "");
      refresh();
      return;
    }
    toast("已赎回 " + count + " 个市场");
    redeemOpen.value = false;
    void connectTrading(false).catch(() => undefined);
    refresh();
  } catch (error) {
    redeemError.value = error instanceof Error ? error.message : String(error);
  } finally {
    redeeming.value = false;
  }
}

async function acknowledge(): Promise<void> {
  acknowledgeError.value = "";
  try {
    session.trading = await post<TradingStatus>("acknowledge", { id: acknowledgeId.value });
    save("poly:pending-order", null);
    acknowledgeOpen.value = false;
  } catch (error) {
    acknowledgeError.value = error instanceof Error ? error.message : String(error);
  }
}

async function nextPage(): Promise<void> {
  if (page.value < pages.value - 1) {
    page.value++;
    return;
  }
  if (!account.activityCursor) return;
  await loadActivity(false);
  page.value = Math.min(page.value + 1, Math.ceil(visible.value.length / PAGE) - 1);
}

refresh();
usePolling(10000, () => true, () => void loadOrders(Boolean(session.trading?.connected)));
usePolling(30000, () => true, () => void loadAccount());
</script>

<template>
  <section class="view">
    <div class="page-heading">
      <div>
        <span class="eyebrow">账户</span>
        <h1>持仓与挂单</h1>
      </div>
      <button class="quiet" @click="refresh">刷新账户<span class="refresh-time">{{ refreshedAt }}</span></button>
    </div>

    <div class="account-metrics">
      <div v-for="[label, value] in summary" :key="label" class="metric">
        <span>{{ label }}</span>
        <strong>{{ value }}</strong>
      </div>
    </div>

    <section class="data-section">
      <div class="pane-title">
        <h2>当前持仓</h2>
        <span class="muted">点击市场可查看或交易</span>
      </div>
      <PositionTable :positions="account.positions" :error="account.error" />
    </section>

    <section class="data-section">
      <div class="pane-title">
        <h2>挂单</h2>
        <button class="quiet danger" @click="askCancel(account.orders)">撤销当前列表挂单</button>
      </div>
      <p class="inline-note">仅显示当前签名账户的订单；官网或其他 Session Key 的挂单可能不在此列表中。</p>

      <div v-if="account.ordersError" class="error">{{ account.ordersError }}</div>
      <a-table
        v-else
        :columns="orderColumns"
        :data-source="account.orders"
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
            <span :class="record.side === 'BUY' ? 'up' : 'down'">
              {{ record.side === "BUY" ? "买入" : "卖出" }}
            </span>
          </template>
          <template v-else-if="column.key === 'price'">
            {{ cents(record.price) }}
          </template>
          <template v-else-if="column.key === 'size'">
            {{ number(record.originalSize) }} / {{ number(record.sizeMatched) }}
          </template>
          <template v-else-if="column.key === 'orderType'">
            {{ record.orderType }}
          </template>
          <template v-else-if="column.key === 'createdAt'">
            {{ date(record.createdAt) }}
          </template>
          <template v-else-if="column.key === 'expiresAt'">
            {{ record.orderType === "GTC" || !record.expiresAt ? "—" : date(record.expiresAt) }}
          </template>
          <template v-else-if="column.key === 'action'">
            <button class="danger" @click="askCancel([record])">撤单</button>
          </template>
        </template>
      </a-table>
      <div v-for="entry in session.trading?.unresolved ?? []" :key="entry.id" class="error">
        <p>有一笔订单结果不确定（{{ date(entry.at / 1000) }}）。请核对本终端与官网的挂单、成交和持仓。</p>
        <button @click="acknowledgeId = entry.id; acknowledgeError = ''; acknowledgeOpen = true">我已核对这笔订单</button>
      </div>
    </section>

    <section class="data-section">
      <div class="sub-tabs" role="group" aria-label="历史记录">
        <button type="button" :class="{ selected: history === 'activity' }" @click="history = 'activity'">账户活动</button>
        <button type="button" :class="{ selected: history === 'redeemable' }" @click="history = 'redeemable'">
          已结算未赎回 {{ redeemableShown.length }}
        </button>
      </div>
      <div v-if="history === 'redeemable'">
        <div class="pane-title">
          <span class="muted">
            {{ redeemableHidden ? "已隐藏 " + redeemableHidden + " 个结算价为 0 的持仓" : "结算价为 0 的持仓不在此列" }}
          </span>
          <button class="quiet" :disabled="!redeemableShown.length" @click="askRedeem">全部赎回</button>
        </div>
        <PositionTable :positions="redeemableShown" :error="account.error" empty-text="没有可赎回的持仓" />
      </div>
      <div v-else>
        <div v-if="account.activityError" class="error">{{ account.activityError }}</div>
        <a-table
          v-else
          :columns="activityColumns"
          :data-source="slice"
          :pagination="false"
          :locale="{ emptyText: '暂无账户活动' }"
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
        <div class="pager">
          <button class="quiet" :disabled="page === 0" @click="page--">上一页</button>
          <span class="muted">{{ Math.min(page, pages - 1) + 1 }} / {{ pages }}</span>
          <button class="quiet" :disabled="page >= pages - 1 && !account.activityCursor" @click="nextPage">下一页</button>
        </div>
      </div>
    </section>

    <DialogShell v-model:open="cancelOpen" title="确认撤单">
      <p>撤销当前列表中的 {{ cancelTargets.length }} 笔挂单。已成交部分不会撤回。</p>
      <p v-if="cancelError" class="error">{{ cancelError }}</p>
      <div class="dialog-actions">
        <button :disabled="cancelling" @click="cancelOpen = false">返回</button>
        <button class="primary" :disabled="cancelling" @click="confirmCancel">确认撤销 {{ cancelTargets.length }} 笔</button>
      </div>
    </DialogShell>

    <DialogShell v-model:open="redeemOpen" title="全部赎回">
      <p>赎回列表中的 {{ redeemableShown.length }} 个持仓，预计到账 {{ money(redeemValue) }}。每个市场单独提交一笔链上交易，需要等待确认。</p>
      <p class="inline-note">结算价为 0 的持仓不赎回。赎回按市场结清，同一市场的其他结果会一并处理。</p>
      <p v-if="redeemError" class="error">{{ redeemError }}</p>
      <div class="dialog-actions">
        <button :disabled="redeeming" @click="redeemOpen = false">返回</button>
        <button class="primary" :disabled="redeeming" @click="confirmRedeem">
          {{ redeeming ? "赎回中，请稍候" : "确认赎回" }}
        </button>
      </div>
    </DialogShell>

    <DialogShell v-model:open="acknowledgeOpen" title="确认已人工核对">
      <p>只有确认这笔请求的实际成交和挂单情况后再继续。此操作不会撤单，也不会重新下单，只解除新订单锁定。</p>
      <p v-if="acknowledgeError" class="error">{{ acknowledgeError }}</p>
      <div class="dialog-actions">
        <button @click="acknowledgeOpen = false">返回</button>
        <button class="primary" @click="acknowledge">已核对，解除锁定</button>
      </div>
    </DialogShell>
  </section>
</template>
