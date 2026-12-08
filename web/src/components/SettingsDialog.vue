<script setup lang="ts">
import { computed } from "vue";

import { money } from "../format";
import { connectTrading, session } from "../stores/session";
import DialogShell from "./DialogShell.vue";

const open = defineModel<boolean>("open", { required: true });

const status = computed(() => session.trading);
const readiness = computed(() => status.value?.readiness);

const rows = computed(() => {
  const current = status.value;
  const ready = readiness.value;
  const checks: [string, string][] = [
    ["签名私钥", current?.configured ? "本机已配置" : "等待填写"],
    ["交易开关", current?.enabled ? "已开启" : "未开启"],
    ["API 认证", current?.connected ? "已连接" : "未连接"],
  ];
  if (ready) {
    checks.push(
      ["账户余额", money(ready.balance) + " pUSD"],
      ["可用余额", money(ready.availableBalance) + " pUSD（已扣除本签名账户挂单）"],
      ["买入授权", ready.collateralApproved ? "已授权" : "需在官网完成"],
      ["当前挂单", ready.openOrders + " 笔"],
      ["地区检查", ready.regionBlocked ? "当前地区不可交易" : "通过"],
      ["账户模式", ready.closedOnly ? "仅允许平仓" : "正常"],
    );
  }
  return checks;
});

const checkColumns = [
  { title: "检查项目", dataIndex: "item", key: "item" },
  { title: "状态", dataIndex: "state", key: "state" },
];

const checkRows = computed(() => rows.value.map((row) => ({ item: row[0], state: row[1] })));

const note = computed(() => {
  const ready = readiness.value;
  if (!ready) return "";
  if (ready.regionBlocked) return "当前地区不允许交易。";
  if (ready.closedOnly) return "该账户目前只能卖出平仓。";
  if (ready.canBuy) return "买入条件已通过。下单时会再次核对盘口、余额和授权。";
  return "连接成功；买入仍需足够的可用余额和交易授权。";
});

async function connect(): Promise<void> {
  try {
    await connectTrading(true);
  } catch {
    // 错误已经写进 session.trading.error，弹层里直接显示。
  }
}
</script>

<template>
  <DialogShell v-model:open="open" title="交易账户">
    <p class="inline-note">看盘钱包：{{ session.config.walletAddress ?? "尚未设置" }}</p>
    <p v-if="status?.account?.signer" class="inline-note">签名地址：{{ status.account.signer }}</p>
    <a-table
      :columns="checkColumns"
      :data-source="checkRows"
      :pagination="false"
      row-key="item"
      size="small"
    />
    <p v-if="status?.error" class="error">{{ status.error }}</p>
    <p v-if="note" class="inline-note">{{ note }}</p>
    <ol class="setup-list">
      <li>用登录 Polymarket 的同一个邮箱或 Google 账户打开 <a href="https://reveal.magic.link/polymarket" target="_blank" rel="noopener noreferrer">reveal.magic.link/polymarket</a>，取回 Magic 钱包私钥。</li>
      <li>把私钥写入本机 <code>.env.trading</code> 的 <code>POLYMARKET_SIGNER_PRIVATE_KEY</code>，或用 <code>configure-trading-key.bat</code> 从剪贴板写入。</li>
      <li>钱包沿用 .env 的地址；设置 <code>POLYMARKET_ENABLE_TRADING=1</code>。</li>
      <li>保存文件后点击“检查并连接”，无需重启。已连接后更换密钥或账户需重启服务。</li>
    </ol>
    <p class="inline-note">本账户是旧版 Proxy Wallet，不需要申请 Session Key 或 Builder 管理权限。这把私钥等同于账户完整控制权，只写在本机文件中，不要粘贴到页面或聊天。</p>
    <a href="https://docs.polymarket.com/trading/wallets-auth" target="_blank" rel="noopener noreferrer">官方钱包与认证说明 ↗</a>
    <button class="primary" @click="connect">{{ status?.connected ? "重新检查账户" : "检查并连接" }}</button>
  </DialogShell>
</template>
