<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import { api } from "../api";
import PositionTable from "../components/PositionTable.vue";
import RecentTable from "../components/RecentTable.vue";
import { arr, recentMarkets, type RecentMarket } from "../format";
import { account, loadAccount } from "../stores/account";
import type { EventItem } from "../types";

const router = useRouter();

const PREVIEW = 8;

const urlInput = ref("");
const urlError = ref("");
const urlBusy = ref(false);
const urlField = ref<HTMLInputElement | null>(null);
const recent = ref<RecentMarket[]>([]);

function parseMarketUrl(value: string): { eventSlug: string; marketSlug: string } {
  const raw = value.trim();
  if (!raw || raw.length > 2048) throw new Error("请粘贴完整的 Polymarket 市场链接");
  // 从官网地址栏复制时常常没有协议头，先补上再解析。
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "https://" + raw;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error("链接格式无效，请粘贴 https://polymarket.com/zh/event/.../... 链接");
  }
  if (!["polymarket.com", "www.polymarket.com"].includes(url.hostname.toLowerCase())) {
    throw new Error("只接受 Polymarket 官方链接（polymarket.com）");
  }
  if (url.protocol === "http:") url.protocol = "https:";
  if (url.protocol !== "https:") throw new Error("只接受 https 链接");
  const parts = url.pathname.split("/").filter(Boolean);
  const eventIndex = parts.indexOf("event");
  const eventSlug = eventIndex >= 0 ? (parts[eventIndex + 1] ?? "") : "";
  const marketSlug = eventIndex >= 0 ? (parts[eventIndex + 2] ?? "") : "";
  if (!eventSlug || !/^[a-z0-9-]+$/.test(eventSlug)) {
    throw new Error("链接格式无效，请粘贴 https://polymarket.com/zh/event/... 链接");
  }
  if (marketSlug && !/^[a-z0-9-]+$/.test(marketSlug)) {
    throw new Error("链接中的市场名称无效，请重新从 Polymarket 复制");
  }
  return { eventSlug, marketSlug };
}

onMounted(() => {
  recent.value = recentMarkets();
  void loadAccount(8);  // 首页只显示 8 条
});

async function openUrl(): Promise<void> {
  urlError.value = "";
  urlBusy.value = true;
  try {
    const { eventSlug, marketSlug } = parseMarketUrl(urlInput.value);
    const event = await api<EventItem>("/api/event?slug=" + encodeURIComponent(eventSlug));
    const list = event.markets ?? [];
    const market = marketSlug
      ? list.find((item) => item.slug === marketSlug)
      : (list.find((item) => !item.closed && item.active !== false) ?? list[0]);
    if (!market) throw new Error("找不到这个市场，可能已下架或链接已变化");
    const token = arr(market.clobTokenIds)[0];
    if (!token) throw new Error("这个市场暂时没有可交易的结果 token");
    const params = new URLSearchParams({ market: market.id, token });
    await router.push("/event/" + encodeURIComponent(event.slug) + "?" + params);
  } catch (error) {
    urlError.value = error instanceof Error ? error.message : String(error);
    // 原来的链接全选起来，下一次粘贴直接替换，不用再手动清空。
    await nextTick();
    urlField.value?.focus();
    urlField.value?.select();
  } finally {
    urlBusy.value = false;
  }
}
</script>

<template>
  <section class="view">
    <form class="market-entry" autocomplete="off" :class="{ invalid: Boolean(urlError) }" @submit.prevent="openUrl">
      <div class="market-entry-row">
        <label class="sr-only" for="market-url">Polymarket 市场链接</label>
        <input
          id="market-url"
          ref="urlField"
          v-model="urlInput"
          type="text"
          inputmode="url"
          placeholder="粘贴 Polymarket 市场链接"
          autocomplete="off"
          required
          @input="urlError = ''"
        />
        <button type="submit" class="primary" :disabled="urlBusy">打开</button>
      </div>
      <p v-if="urlError" class="error market-entry-error" role="alert">{{ urlError }}</p>
    </form>

    <section class="data-section">
      <h2>
        最近打开
        <router-link v-if="recent.length > PREVIEW" to="/history">展开全部</router-link>
      </h2>
      <RecentTable :items="recent.slice(0, PREVIEW)" />
    </section>

    <section class="data-section">
      <h2>
        当前持仓
        <router-link v-if="account.positions.length > PREVIEW" to="/account">展开全部</router-link>
      </h2>
      <PositionTable :positions="account.positions.slice(0, PREVIEW)" :error="account.error" empty-text="暂无持仓" />
    </section>
  </section>
</template>
