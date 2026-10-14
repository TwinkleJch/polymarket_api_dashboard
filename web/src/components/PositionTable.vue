<script setup lang="ts">
import { useRouter } from "vue-router";

import { api } from "../api";
import { arr, cents, money, number, outcomeLabel, sideClass } from "../format";
import { session, toast } from "../stores/session";
import type { Market, Position } from "../types";

defineProps<{ positions: Position[]; error: string; emptyText?: string }>();

const router = useRouter();

function feePercent(position: Position): number | null {
  const cost = Number(position.initialValue);
  if (!Number.isFinite(cost) || cost <= 0) return null;
  return Number(((Number(position.entryFees) / cost) * 100).toFixed(2));
}

function toWin(position: Position): number {
  return Math.max(0, Number(position.size) * (1 - Number(position.avgPrice)));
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
  <div v-else-if="!positions.length" class="empty">{{ emptyText ?? "这里暂无持仓" }}</div>
  <div v-else class="table-wrap">
    <table class="positions">
      <thead>
        <tr>
          <th>市场</th>
          <th>数量</th>
          <th class="rate">手续费</th>
          <th>可赢利</th>
          <th>买入均价</th>
          <th>当前价</th>
          <th>成本</th>
          <th>市值</th>
          <th class="rate">盈亏</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="position in positions" :key="position.tokenId">
          <td class="position-market">
            <span :class="'position-side ' + sideClass(position.outcome)">{{ outcomeLabel(position.outcome, session.locale) }}</span>
            <a href="#account" @click.prevent="open(position)">{{ position.title }}</a>
          </td>
          <td>{{ number(position.size) }}</td>
          <td class="rate">
            <span class="amount-rate">
              <span class="amount-rate-money">{{ money(position.entryFees) }}</span>
              <span v-if="feePercent(position) !== null" class="amount-rate-pct">· {{ feePercent(position) }}%</span>
            </span>
          </td>
          <td>{{ money(toWin(position)) }}</td>
          <td>{{ cents(position.avgPrice) }}</td>
          <td :class="position.currentPrice >= position.avgPrice ? 'up' : 'down'">{{ cents(position.currentPrice) }}</td>
          <td>{{ money(position.initialValue) }}</td>
          <td :class="position.currentValue >= position.initialValue ? 'up' : 'down'">{{ money(position.currentValue) }}</td>
          <td :class="'rate ' + (position.totalPnl >= 0 ? 'up' : 'down')">
            <span class="amount-rate">
              <span class="amount-rate-money">{{ money(position.totalPnl) }}</span>
              <span v-if="position.initialValue > 0" class="amount-rate-pct">
                · {{ Number(((position.totalPnl / position.initialValue) * 100).toFixed(2)) }}%
              </span>
            </span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
