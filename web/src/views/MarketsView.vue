<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api";
import MarketCard from "../components/MarketCard.vue";
import { arr } from "../format";
import { usePolling } from "../polling";
import { loadCategories, loadMarkets, loadSubcategories, markets } from "../stores/markets";
import { session } from "../stores/session";
import type { EventItem } from "../types";

const route = useRoute();
const router = useRouter();
const favorites = computed(() => route.path === "/favorites");

const search = ref(markets.query);
const urlInput = ref("");
const urlError = ref("");
const urlBusy = ref(false);
const refreshedAt = ref("");

function reload(): void {
  void loadMarkets(true, favorites.value ? session.favorites : null).then(() => {
    refreshedAt.value = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  });
}

function selectCategory(slug: string): void {
  markets.category = slug;
  markets.subtag = "";
  markets.query = "";
  search.value = "";
  void loadSubcategories();
  reload();
}

function submitSearch(): void {
  markets.query = search.value.trim();
  reload();
}

function parseMarketUrl(value: string): { eventSlug: string; marketSlug: string } {
  const raw = value.trim();
  if (!raw || raw.length > 2048) throw new Error("请粘贴完整的 Polymarket 市场链接");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("链接格式无效，请粘贴 https://polymarket.com/zh/event/.../... 链接");
  }
  if (url.protocol !== "https:" || !["polymarket.com", "www.polymarket.com"].includes(url.hostname.toLowerCase())) {
    throw new Error("只接受 Polymarket 官方 https 链接");
  }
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
  } finally {
    urlBusy.value = false;
  }
}

const searching = computed(() => Boolean(markets.query));
const isNew = computed(() => markets.category === "new");
const context = computed(() =>
  searching.value
    ? "搜索“" + markets.query + "”：全部分类，按搜索相关性排列。"
    : isNew.value
      ? "最新：按官网上线时间倒序排列。"
      : "",
);

onMounted(() => {
  void loadCategories();
  reload();
});

// 市场和自选是同一个组件，来回切换时不会重新挂载，要自己重新取数。
watch(
  () => route.path,
  () => reload(),
);

usePolling(300000, () => !favorites.value, () => void loadCategories());
</script>

<template>
  <section class="view">
    <div class="page-heading">
      <div>
        <span class="eyebrow">{{ favorites ? "持续关注" : "发现机会" }}</span>
        <h1>{{ favorites ? "自选市场" : "市场" }}</h1>
      </div>
      <span class="muted">{{ markets.events.length ? "已加载 " + markets.events.length + " 个事件" : "0 个事件" }}</span>
    </div>

    <section v-if="!favorites" class="market-entry" aria-labelledby="market-entry-title">
      <div class="market-entry-copy">
        <span class="eyebrow">快速交易</span>
        <h2 id="market-entry-title">粘贴 Polymarket 市场链接</h2>
        <p>打开后选择 Yes 或 No，系统会先校验盘口、账户、余额和市场状态。</p>
      </div>
      <form class="market-entry-form" @submit.prevent="openUrl">
        <label class="sr-only" for="market-url">Polymarket 市场链接</label>
        <input id="market-url" v-model="urlInput" type="url" placeholder="https://polymarket.com/zh/event/.../..." autocomplete="url" required />
        <button type="submit" class="primary" :disabled="urlBusy">打开市场</button>
      </form>
      <p v-if="urlError" class="error" role="alert">{{ urlError }}</p>
    </section>

    <form v-if="!favorites" class="market-toolbar" @submit.prevent="submitSearch">
      <label class="search">
        <span>搜索</span>
        <input v-model="search" type="search" placeholder="事件、人物、球队或关键词" autocomplete="off" maxlength="200" />
        <button type="submit">搜索</button>
      </label>
      <label class="sort">
        排序
        <select v-model="markets.sort" :disabled="searching || isNew" @change="reload">
          <option value="volume24hr">24h 成交量</option>
          <option value="volume">累计成交量</option>
          <option value="liquidity">流动性</option>
          <option value="endDate">即将结束</option>
          <option value="createdAt">创建时间</option>
          <option value="startDate">上线时间 · 最新</option>
        </select>
      </label>
      <button type="button" class="quiet" @click="reload">刷新<span class="refresh-time">{{ refreshedAt }}</span></button>
    </form>

    <nav v-if="!favorites" class="categories" aria-label="市场分类">
      <button
        v-for="category in markets.categories"
        :key="category.slug"
        :class="{ selected: markets.category === category.slug }"
        @click="selectCategory(category.slug)"
      >
        {{ category.label }}
      </button>
    </nav>

    <nav v-if="!favorites && !searching && markets.subcategories.length" class="subcategories" aria-label="细分分组">
      <button :class="{ selected: markets.subtag === '' }" @click="markets.subtag = ''; reload()">
        {{ session.locale === "zh" ? "全部" : "All" }}
      </button>
      <button
        v-for="tag in markets.subcategories"
        :key="tag.slug"
        :class="{ selected: markets.subtag === tag.slug }"
        @click="markets.subtag = tag.slug; reload()"
      >
        {{ tag.label }}
      </button>
    </nav>

    <div v-if="!favorites" class="market-context">
      <label v-if="isNew && !searching">
        最新市场范围
        <select v-model="markets.recurrence" @change="reload">
          <option value="none">非周期市场</option>
          <option value="all">全部周期</option>
          <option value="daily">每日</option>
          <option value="weekly">每周</option>
          <option value="monthly">每月</option>
          <option value="annual">每年</option>
        </select>
      </label>
      <label>
        到期日
        <select v-model="markets.deadline" @change="reload">
          <option value="">不限</option>
          <option value="2026-11-01">2026-11-01 之前</option>
          <option value="2026-12-01">2026-12-01 之前</option>
          <option value="2027-01-01">2027-01-01 之前</option>
        </select>
      </label>
      <a :href="markets.categorySourceUrl || undefined" target="_blank" rel="noopener noreferrer">{{ markets.categorySource || "官网分组" }}</a>
      <span>中文内容来自官网翻译；尚未翻译的内容保留原文。</span>
    </div>

    <div v-if="context && !favorites" class="inline-note">{{ markets.notice || context }}</div>

    <div v-if="markets.loading" class="market-grid">
      <div v-for="index in 6" :key="index" class="skeleton" aria-label="加载中"></div>
    </div>
    <div v-else-if="markets.error" class="error">{{ markets.error }}</div>
    <div v-else-if="!markets.events.length" class="empty">
      {{ favorites ? "还没有自选市场。点击事件旁的 ☆ 即可收藏。" : "未找到匹配的市场，试试其他关键词或分类。" }}
    </div>
    <div v-else class="market-grid">
      <MarketCard v-for="event in markets.events" :key="event.id" :event="event" />
    </div>

    <div class="pagination">
      <button v-if="markets.hasMore" :disabled="markets.loading" @click="loadMarkets(false, favorites ? session.favorites : null)">
        加载更多市场
      </button>
    </div>
  </section>
</template>
