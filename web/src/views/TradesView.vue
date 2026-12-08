<script setup lang="ts">
import { ref } from "vue";

import OutcomeTag from "../components/OutcomeTag.vue";
import { cents, date, number } from "../format";
import { session } from "../stores/session";
import { usePolling } from "../polling";
import { account, loadTrades } from "../stores/account";

const browsing = ref(false);
const refreshedAt = ref("");

const tradeColumns = [
  { title: "时间", key: "time", width: 140 },
  { title: "市场", key: "title", dataIndex: "title" },
  { title: "结果", key: "outcome", width: 90 },
  { title: "方向", key: "side", width: 80 },
  { title: "价格", key: "price", width: 100 },
  { title: "数量", key: "size", width: 120 },
];

function tradeKey(record: { timestamp: number; conditionId?: string; price: number; size: number }): string {
  return (record.conditionId ?? "") + "|" + record.timestamp + "|" + record.price + "|" + record.size;
}

function officialUrl(slug: string | undefined): string {
  return "https://polymarket.com" + (session.locale === "zh" ? "/zh/event/" : "/event/") + encodeURIComponent(slug ?? "");
}

function refresh(): void {
  browsing.value = false;
  void loadTrades(true).then(() => {
    refreshedAt.value = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  });
}

function more(): void {
  browsing.value = true;
  void loadTrades(false);
}

refresh();
// 浏览历史时暂停自动刷新。
usePolling(10000, () => !browsing.value, () => void loadTrades(true));
</script>

<template>
  <section class="view">
    <div class="page-heading">
      <div>
        <span class="eyebrow">市场动态</span>
        <h1>全市场成交</h1>
      </div>
      <button class="quiet" @click="refresh">刷新<span class="refresh-time">{{ refreshedAt }}</span></button>
    </div>
    <p class="inline-note">每 10 秒更新最新成交。浏览历史时暂停自动刷新。</p>
    <div v-if="account.tradesError" class="error">{{ account.tradesError }}</div>
    <a-table
      v-else
      :columns="tradeColumns"
      :data-source="account.trades"
      :pagination="false"
      :locale="{ emptyText: '暂无成交' }"
      :row-key="tradeKey"
      size="small"
    >
      <template #bodyCell="{ column, record }">
        <template v-if="column.key === 'time'">{{ date(record.timestamp) }}</template>
        <template v-else-if="column.key === 'title'">
          <a v-if="record.eventSlug" :href="officialUrl(record.eventSlug)" target="_blank" rel="noopener noreferrer">{{ record.title }}</a>
          <span v-else>{{ record.title }}</span>
        </template>
        <template v-else-if="column.key === 'outcome'"><OutcomeTag :outcome="record.outcome" /></template>
        <template v-else-if="column.key === 'side'">
          <span :class="record.side === 'BUY' ? 'up' : 'down'">{{ record.side === "BUY" ? "买入" : "卖出" }}</span>
        </template>
        <template v-else-if="column.key === 'price'">{{ cents(record.price) }}</template>
        <template v-else-if="column.key === 'size'">{{ number(record.size) }}</template>
      </template>
    </a-table>
    <button v-if="account.tradesCursor" @click="more">更多成交</button>
  </section>
</template>
