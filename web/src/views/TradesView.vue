<script setup lang="ts">
import { ref } from "vue";

import DataTable from "../components/DataTable.vue";
import { cents, date, number, outcomeLabel } from "../format";
import { usePolling } from "../polling";
import { account, loadTrades } from "../stores/account";
import { session } from "../stores/session";

const browsing = ref(false);
const refreshedAt = ref("");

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
    <DataTable
      :headers="['时间', '市场', '结果', '方向', '价格', '数量']"
      :error="account.tradesError"
      :empty="account.trades.length ? '' : '暂无成交'"
    >
      <tr v-for="(trade, index) in account.trades" :key="index">
        <td>{{ date(trade.timestamp) }}</td>
        <td>{{ trade.title }}</td>
        <td>{{ outcomeLabel(trade.outcome, session.locale) }}</td>
        <td :class="trade.side === 'BUY' ? 'up' : 'down'">{{ trade.side === "BUY" ? "买入" : "卖出" }}</td>
        <td class="num">{{ cents(trade.price) }}</td>
        <td class="num">{{ number(trade.size) }}</td>
      </tr>
    </DataTable>
    <button v-if="account.tradesCursor" @click="more">更多成交</button>
  </section>
</template>
