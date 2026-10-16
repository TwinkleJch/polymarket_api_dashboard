<script setup lang="ts">
import { useRouter } from "vue-router";

import { compact, type RecentMarket } from "../format";

defineProps<{ items: RecentMarket[] }>();

const router = useRouter();

const columns = [
  { title: "市场", key: "market" },
  { title: "累计成交量", key: "volume", align: "right" as const, width: 130 },
  { title: "24h 成交量", key: "volume24hr", align: "right" as const, width: 130 },
  { title: "一周成交量", key: "volume1wk", align: "right" as const, width: 130 },
  { title: "流动性", key: "liquidity", align: "right" as const, width: 120 },
  { title: "打开时间", key: "openedAt", width: 130 },
];

function open(item: RecentMarket): void {
  const params = new URLSearchParams({ market: item.marketId });
  void router.push("/event/" + encodeURIComponent(item.eventSlug) + "?" + params);
}

function usd(value: number | null): string {
  return value === null ? "—" : "$" + compact(value);
}

function when(timestamp: number): string {
  return new Date(timestamp).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
</script>

<template>
  <p v-if="!items.length" class="inline-note">还没有打开过市场。粘贴一个链接后，这里会留下记录。</p>
  <a-table
    v-else
    class="positions"
    :columns="columns"
    :data-source="items"
    :pagination="false"
    row-key="eventSlug"
    size="small"
  >
    <template #bodyCell="{ column, record }">
      <template v-if="column.key === 'market'">
        <a href="#" @click.prevent="open(record)">{{ record.eventTitle }}</a>
      </template>
      <template v-else-if="column.key === 'volume'">{{ usd(record.volume) }}</template>
      <template v-else-if="column.key === 'volume24hr'">{{ usd(record.volume24hr) }}</template>
      <template v-else-if="column.key === 'volume1wk'">{{ usd(record.volume1wk) }}</template>
      <template v-else-if="column.key === 'liquidity'">{{ usd(record.liquidity) }}</template>
      <template v-else-if="column.key === 'openedAt'">{{ when(record.openedAt) }}</template>
    </template>
  </a-table>
</template>
