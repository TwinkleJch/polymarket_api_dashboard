<script setup lang="ts">
import { useRouter } from "vue-router";

import { compact, type RecentMarket } from "../format";

defineProps<{ items: RecentMarket[] }>();

const router = useRouter();

function open(item: RecentMarket): void {
  const params = new URLSearchParams({ market: item.marketId });
  void router.push("/event/" + encodeURIComponent(item.eventSlug) + "?" + params);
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
  <div v-else class="table-wrap">
    <table class="positions">
      <thead>
        <tr>
          <th>市场</th>
          <th>累计成交量</th>
          <th>24h 成交量</th>
          <th>一周成交量</th>
          <th>流动性</th>
          <th>打开时间</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in items" :key="item.eventSlug">
          <td class="position-market">
            <a href="#" @click.prevent="open(item)">{{ item.eventTitle }}</a>
          </td>
          <td>{{ item.volume === null ? "—" : "$" + compact(item.volume) }}</td>
          <td>{{ item.volume24hr === null ? "—" : "$" + compact(item.volume24hr) }}</td>
          <td>{{ item.volume1wk === null ? "—" : "$" + compact(item.volume1wk) }}</td>
          <td>{{ item.liquidity === null ? "—" : "$" + compact(item.liquidity) }}</td>
          <td>{{ when(item.openedAt) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
