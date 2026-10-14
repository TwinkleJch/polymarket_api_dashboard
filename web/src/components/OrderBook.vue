<script setup lang="ts">
import { computed } from "vue";

import { cents, number } from "../format";
import type { Book, BookLevel } from "../types";

const props = defineProps<{ book: Book | null; error: string }>();
const emit = defineEmits<{ pick: [price: number] }>();

const max = computed(() => {
  const book = props.book;
  if (!book) return 1;
  return Math.max(...book.bids.slice(0, 8).map((level) => level.size), ...book.asks.slice(0, 8).map((level) => level.size), 1);
});

function rows(levels: BookLevel[]): { level: BookLevel; total: number }[] {
  let total = 0;
  return levels.slice(0, 8).map((level) => {
    total += level.size;
    return { level, total };
  });
}
</script>

<template>
  <div v-if="!book && error" class="error">{{ error }}</div>
  <div v-else-if="!book" class="loading">正在获取数据…</div>
  <template v-else>
    <div class="book-columns">
      <div v-for="side in [{ levels: book.bids, ask: false }, { levels: book.asks, ask: true }]" :key="String(side.ask)">
        <div class="book-head">
          <span :class="side.ask ? 'down' : 'up'">{{ side.ask ? "卖盘 / 价格" : "买盘 / 价格" }}</span>
          <span>数量</span>
          <span>累计</span>
        </div>
        <p v-if="!side.levels.length" class="muted">暂无挂单</p>
        <button
          v-for="row in rows(side.levels)"
          :key="row.level.price"
          :class="'book-row' + (side.ask ? ' ask' : '')"
          :style="{ '--depth': (row.level.size / max) * 100 + '%' }"
          :title="'以 ' + cents(row.level.price) + ' 填入订单价格'"
          @click="emit('pick', row.level.price)"
        >
          <span :class="side.ask ? 'down' : 'up'">{{ cents(row.level.price) }}</span>
          <span>{{ number(row.level.size) }}</span>
          <span>{{ number(row.total) }}</span>
        </button>
      </div>
    </div>
    <div class="book-stats">
      <span>价差 {{ cents(book.spread) }}</span>
      <span>最小 {{ number(book.minOrderSize) }} 股</span>
      <span>tick {{ cents(book.tickSize) }}</span>
    </div>
  </template>
</template>
