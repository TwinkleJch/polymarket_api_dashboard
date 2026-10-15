<script setup lang="ts">
import { onMounted, ref } from "vue";

import RecentTable from "../components/RecentTable.vue";
import { recentMarkets, type RecentMarket } from "../format";

const items = ref<RecentMarket[]>([]);

onMounted(() => {
  items.value = recentMarkets();
});
</script>

<template>
  <section class="view">
    <div class="page-heading">
      <div><h1>访问历史</h1></div>
      <span class="muted">{{ items.length ? "最近 " + items.length + " 个市场" : "0 个市场" }}</span>
    </div>

    <section class="data-section">
      <RecentTable :items="items" />
    </section>
  </section>
</template>
