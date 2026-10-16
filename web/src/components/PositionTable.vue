<script setup lang="ts">
import { useRouter } from "vue-router";

import { api } from "../api";
import { arr, cents, money, number, outcomeLabel, sideClass } from "../format";
import { session, toast } from "../stores/session";
import type { Market, Position } from "../types";

defineProps<{ positions: Position[]; error: string; emptyText?: string }>();

const router = useRouter();

const columns = [
  { title: "市场", key: "market" },
  { title: "数量", key: "size", align: "right" as const, width: 110 },
  { title: "手续费", key: "fee", align: "right" as const, width: 150 },
  { title: "可赢利", key: "toWin", align: "right" as const, width: 110 },
  { title: "买入均价", key: "avgPrice", align: "right" as const, width: 100 },
  { title: "当前价", key: "currentPrice", align: "right" as const, width: 100 },
  { title: "成本", key: "cost", align: "right" as const, width: 120 },
  { title: "市值", key: "value", align: "right" as const, width: 120 },
  { title: "盈亏", key: "pnl", align: "right" as const, width: 170 },
];

function feePercent(position: Position): number | null {
  const cost = Number(position.initialValue);
  if (!Number.isFinite(cost) || cost <= 0) return null;
  return Number(((Number(position.entryFees) / cost) * 100).toFixed(2));
}

function toWin(position: Position): number {
  return Math.max(0, Number(position.size) * (1 - Number(position.avgPrice)));
}

function pnlPercent(position: Position): number | null {
  if (position.initialValue <= 0) return null;
  return Number(((position.totalPnl / position.initialValue) * 100).toFixed(2));
}

async function open(position: Position): Promise<void> {
  try {
    if (position.eventSlug) {
      const event = await api<{ slug: string; markets?: Market[] }>(
        "/api/event?slug=" + encodeURIComponent(position.eventSlug),
      );
      const market = event.markets?.find((item) => arr(item.clobTokenIds).includes(position.tokenId));
      const params = new URLSearchParams();
      if (market) params.set("market", market.id);
      params.set("token", position.tokenId);
      await router.push("/event/" + encodeURIComponent(event.slug) + "?" + params);
      return;
    }
    const markets = await api<Market[]>("/api/market?conditionId=" + encodeURIComponent(position.conditionId));
    const market = Array.isArray(markets) ? markets[0] : undefined;
    const slug = market?.events?.[0]?.slug;
    if (slug && market) {
      const params = new URLSearchParams({ market: market.id, token: position.tokenId });
      await router.push("/event/" + encodeURIComponent(slug) + "?" + params);
    } else toast("此持仓缺少事件关联，请按市场名称搜索");
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error));
  }
}
</script>

<template>
  <div v-if="!session.config.walletAddress" class="empty">尚未设置看盘钱包地址。</div>
  <div v-else-if="error" class="error">{{ error }}</div>
  <a-table
    v-else
    class="positions"
    :columns="columns"
    :data-source="positions"
    :pagination="false"
    :locale="{ emptyText: emptyText ?? '这里暂无持仓' }"
    row-key="tokenId"
    size="small"
  >
    <template #bodyCell="{ column, record }">
      <template v-if="column.key === 'market'">
        <span class="position-market">
          <span :class="'position-side ' + sideClass(record.outcome)">{{ outcomeLabel(record.outcome, session.locale) }}</span>
          <a href="#account" @click.prevent="open(record)">{{ record.title }}</a>
        </span>
      </template>
      <template v-else-if="column.key === 'size'">{{ number(record.size) }}</template>
      <template v-else-if="column.key === 'fee'">
        {{ money(record.entryFees) }}<span v-if="feePercent(record) !== null" class="muted"> · {{ feePercent(record) }}%</span>
      </template>
      <template v-else-if="column.key === 'toWin'">{{ money(toWin(record)) }}</template>
      <template v-else-if="column.key === 'avgPrice'">{{ cents(record.avgPrice) }}</template>
      <template v-else-if="column.key === 'currentPrice'">
        <span :class="record.currentPrice >= record.avgPrice ? 'up' : 'down'">{{ cents(record.currentPrice) }}</span>
      </template>
      <template v-else-if="column.key === 'cost'">{{ money(record.initialValue) }}</template>
      <template v-else-if="column.key === 'value'">
        <span :class="record.currentValue >= record.initialValue ? 'up' : 'down'">{{ money(record.currentValue) }}</span>
      </template>
      <template v-else-if="column.key === 'pnl'">
        <span :class="record.totalPnl >= 0 ? 'up' : 'down'">
          {{ money(record.totalPnl) }}<span v-if="pnlPercent(record) !== null"> · {{ pnlPercent(record) }}%</span>
        </span>
      </template>
    </template>
  </a-table>
</template>
