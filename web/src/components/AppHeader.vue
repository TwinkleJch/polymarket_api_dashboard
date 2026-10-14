<script setup lang="ts">
import { computed } from "vue";

import { money, shortAddress } from "../format";
import { currentBook, streamOpen } from "../stream";
import { detail } from "../stores/detail";
import { save } from "../format";
import { session, setTheme } from "../stores/session";

defineEmits<{ "open-settings": [] }>();

const NAV = [
  ["markets", "市场"],
  ["favorites", "自选"],
  ["trades", "成交流水"],
  ["account", "持仓与挂单"],
  ["wallet", "钱包"],
  ["fees", "文档"],
];

const connection = computed(() => {
  const book = currentBook();
  const live = session.connected && streamOpen() && book?.source === "stream";
  if (!detail.token) return { text: "按需订阅行情", live: false };
  if (live) return { text: "实时行情已连接", live: true };
  if (book?.source === "snapshot") return { text: "快照行情", live: false };
  return { text: "行情重连中", live: false };
});

function toggleTheme(): void {
  setTheme(session.theme === "dark" ? "light" : "dark");
}

function changeLocale(event: Event): void {
  save("poly:locale", (event.target as HTMLSelectElement).value);
  location.reload();
}
</script>

<template>
  <header class="topbar">
    <router-link class="brand" to="/markets">
      <b class="brand-mark">P</b>
      <span>Polymarket<small>个人交易终端</small></span>
    </router-link>
    <nav aria-label="主导航">
      <router-link v-for="[name, label] in NAV" :key="name" :to="'/' + name" active-class="active">{{ label }}</router-link>
    </nav>
    <div class="header-status">
      <router-link class="header-funds" to="/wallet" aria-label="资产组合和现金">
        <span><small>资产组合</small><b>{{ session.portfolio === null ? "—" : money(session.portfolio) }}</b></span>
        <span><small>现金</small><b>{{ session.cash === null ? "—" : money(session.cash) }}</b></span>
      </router-link>
      <label class="language-picker">
        <span class="sr-only">市场语言</span>
        <select :value="session.locale" aria-label="市场语言" @change="changeLocale">
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </label>
      <span :class="'connection' + (connection.live ? ' live' : '')">{{ connection.text }}</span>
      <button class="quiet" aria-label="切换配色" @click="toggleTheme">{{ session.theme === "dark" ? "浅色" : "深色" }}</button>
      <button class="account-pill" @click="$emit('open-settings')">{{ shortAddress(session.config.walletAddress) }}</button>
    </div>
  </header>
</template>
