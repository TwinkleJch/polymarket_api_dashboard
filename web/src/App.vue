<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import { theme as antTheme } from "ant-design-vue";

import { api } from "./api";
import AppHeader from "./components/AppHeader.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import { usePolling } from "./polling";
import { loadAccount } from "./stores/account";
import { clearToastTimer, connectTrading, loadHeaderFunds, refreshTrading, session, toast } from "./stores/session";
import { onAccountChanged } from "./stream";
import { readSaved, save } from "./format";
import type { OrderResult } from "./types";

// 表格走 Ant Design 自己的配色，所以主题要跟着页面的开关一起变，
// 否则深色模式下表头和单元格还是白底。
const antThemeConfig = computed(() => ({
  algorithm: session.theme === "dark" ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm,
  token: {
    colorPrimary: session.theme === "dark" ? "#3cbf96" : "#1d9b74",
    colorSuccess: session.theme === "dark" ? "#3cbf96" : "#157a5b",
    colorError: session.theme === "dark" ? "#d98989" : "#b55252",
    colorWarning: session.theme === "dark" ? "#d4a85a" : "#a67c32",
    colorBgBase: session.theme === "dark" ? "#0e1714" : "#ffffff",
    colorTextBase: session.theme === "dark" ? "#e7f3ee" : "#12352d",
    borderRadius: 9,
    fontSize: 13,
    // 表格 small 尺寸的行距取这两个值，默认偏高。
    paddingXS: 6,
    paddingSM: 8,
  },
}));

const STATUS: Record<string, string> = {
  live: "已挂单",
  matched: "已撮合，等待结算",
  delayed: "已接受，等待延迟撮合",
  unmatched: "未成交",
};

onMounted(async () => {
  document.documentElement.dataset.theme = session.theme;
  try {
    session.config = await api<{ walletAddress: string | null; csrfToken: string; bnbQrAddress: string | null }>("/api/config");
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error));
  }
  onAccountChanged(() => {
    window.setTimeout(() => void connectTrading(false).catch(() => undefined), 800);
  });
  await refreshTrading();
  // 余额只在 connect 里返回。服务端记着已连接时也要读一次，
  // 否则刷新后 readiness 是空的，钱包一直显示未连接。
  if (session.trading?.configured && session.trading.enabled) {
    await connectTrading(false).catch(() => undefined);
    void loadAccount();
  } else {
    void loadHeaderFunds();
  }
  await recoverPending();
});

async function recoverPending(): Promise<void> {
  const pending = readSaved<string | null>("poly:pending-order", null);
  if (!pending) return;
  try {
    const result = await api<OrderResult | null>("/api/trading/result?id=" + encodeURIComponent(pending));
    if (result) {
      if (result.ok) toast((STATUS[result.status ?? ""] ?? result.status ?? "") + " · " + (result.orderId ?? ""));
      else toast("订单未接受：" + (result.message ?? ""));
      save("poly:pending-order", null);
    } else {
      toast("有一次提交尚未确认，请先核对挂单和成交");
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error));
  }
}

usePolling(30000, () => true, () => void loadHeaderFunds());

onBeforeUnmount(() => {
  clearToastTimer();
});
</script>

<template>
  <a-config-provider :theme="antThemeConfig">
  <AppHeader @open-settings="session.settingsOpen = true" />
  <div v-show="session.toast" class="toast" role="status">{{ session.toast }}</div>
  <main>
    <router-view />
  </main>
  <footer>
    <span>Polymarket 数据 · 本地终端</span>
    <span>本地终端</span>
  </footer>
  <SettingsDialog v-model:open="session.settingsOpen" />
  </a-config-provider>
</template>
