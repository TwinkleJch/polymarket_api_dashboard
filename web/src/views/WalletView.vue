<script setup lang="ts">
import { computed, ref, watch } from "vue";

import DepositDialog from "../components/DepositDialog.vue";
import { date, money, number } from "../format";
import { connectTrading, session } from "../stores/session";
import { loadDeposit, wallet } from "../stores/wallet";
import type { BridgeTransaction } from "../types";

const open = ref(false);
const refreshedAt = ref("");

const transferColumns = [
  { title: "时间", key: "time", width: 140 },
  { title: "方向", key: "direction", width: 80 },
  { title: "转出", key: "sent", align: "right" as const, width: 130 },
  { title: "到账", key: "received", align: "right" as const, width: 130 },
  { title: "费用", key: "fee", align: "right" as const, width: 120 },
  { title: "费率", key: "rate", align: "right" as const, width: 90 },
  { title: "状态", key: "status", width: 120 },
];

const POLYGON = "137";
const STATUS: Record<string, string> = {
  DEPOSIT_DETECTED: "已发现转账",
  PROCESSING: "处理中",
  ORIGIN_TX_CONFIRMED: "来源链已确认",
  SUBMITTED: "已提交",
  COMPLETED: "已完成",
  FAILED: "失败",
};

function transferKey(record: { timestamp?: number; type: string; status: string; sentAmount: number | null }): string {
  return record.type + "|" + (record.timestamp ?? 0) + "|" + record.status + "|" + record.sentAmount;
}

interface BridgeRow {
  time?: number;
  sent?: BridgeTransaction;
  received?: BridgeTransaction;
  status: string;
}

function bridgeTransfers(transactions: BridgeTransaction[]): BridgeRow[] {
  const rows = transactions.map((item, index) => ({ ...item, index }));
  const used = new Set<number>();
  const transfers: BridgeRow[] = [];
  for (const row of rows) {
    if (used.has(row.index)) continue;
    const match = rows.find(
      (other) =>
        !used.has(other.index) &&
        other.index !== row.index &&
        other.status === row.status &&
        other.fromChainId !== row.fromChainId &&
        other.createdTimeMs !== undefined &&
        row.createdTimeMs !== undefined &&
        Math.abs(other.createdTimeMs - row.createdTimeMs) <= 60000,
    );
    used.add(row.index);
    if (match) used.add(match.index);
    const [sent, received] = !match
      ? [row, undefined]
      : (row.createdTimeMs ?? 0) <= (match.createdTimeMs ?? 0)
        ? [row, match]
        : [match, row];
    transfers.push({ time: (sent ?? received)?.createdTimeMs, sent, received, status: row.status });
  }
  return transfers.sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
}

function amount(row: BridgeTransaction | undefined): number | null {
  const raw = row?.fromAmountBaseUnit;
  if (raw === undefined) return null;
  const asset = wallet.assets.find(
    (item) => item.chainId === row?.fromChainId && item.token.address.toLowerCase() === row.fromTokenAddress.toLowerCase(),
  );
  return Number(raw) / 10 ** (asset?.token.decimals ?? 6);
}

const recorded = computed(() => wallet.transfers.map((item) => Math.round(item.timestamp)));

function settled(transfer: BridgeRow): boolean {
  return recorded.value.some((timestamp) => Math.abs(timestamp - (transfer.time ?? 0) / 1000) <= 120);
}

interface HistoryRow {
  timestamp: number;
  type: string;
  sentAmount: number | null;
  usdcSize: number | null;
  pending: boolean;
  status: string;
}

const history = computed<HistoryRow[]>(() => {
  const pending = bridgeTransfers(wallet.transactions);
  return [
    ...pending
      .filter((transfer) => transfer.received === undefined || !settled(transfer))
      .map((transfer) => ({
        timestamp: (transfer.time ?? 0) / 1000,
        type: transfer.sent?.fromChainId === POLYGON ? "WITHDRAWAL" : "DEPOSIT",
        sentAmount: amount(transfer.sent),
        usdcSize: amount(transfer.received),
        pending: true,
        status: transfer.status,
      })),
    ...wallet.transfers.map((item) => {
      const match = pending.find(
        (transfer) => transfer.received !== undefined && Math.abs((transfer.time ?? 0) / 1000 - item.timestamp) <= 120,
      );
      return { ...item, usdcSize: item.usdcSize, pending: false, status: "", sentAmount: match ? amount(match.sent) : null };
    }),
  ].sort((a, b) => b.timestamp - a.timestamp);
});

function feeOf(item: HistoryRow): number | null {
  return item.sentAmount === null || item.usdcSize === null ? null : item.sentAmount - item.usdcSize;
}

const totals = computed(() =>
  history.value.reduce(
    (sum, item) => {
      if (item.pending || item.usdcSize === null) return sum;
      sum[item.type === "WITHDRAWAL" ? "out" : "in"] += item.usdcSize;
      const fee = feeOf(item);
      if (fee !== null && item.sentAmount !== null) {
        sum.fee += fee;
        sum.feeBase += item.sentAmount;
      }
      return sum;
    },
    { in: 0, out: 0, fee: 0, feeBase: 0 },
  ),
);

const metrics = computed(() => {
  const funds = wallet.funds;
  const positions = wallet.positions;
  // 总资产和净亏损要现金、持仓两份都在才算得准，缺一份就留空，不拿 0 凑。
  const totalAssets = funds && positions ? funds.balance + positions.value : null;
  const net = totals.value.in - totals.value.out;
  const netLoss = totalAssets === null ? null : net - totalAssets;
  return [
    ["现金余额", funds ? money(funds.balance) : "未连接"],
    ["挂单占用", funds ? money(funds.reserved) : "未连接"],
    ["可用余额", funds ? money(funds.available) : "未连接"],
    ["持仓市值", positions ? money(positions.value) : "—"],
    ["持仓成本", positions ? money(positions.cost) : "—"],
    ["持仓盈亏", positions ? (positions.pnl > 0 ? "+" : "") + money(positions.pnl) : "—"],
    ["总资产", totalAssets === null ? "—" : money(totalAssets)],
    ["净入金", money(net)],
    ["净亏损", netLoss === null ? "—" : money(netLoss)],
  ];
});

function refresh(): void {
  if (!session.config.walletAddress) return;
  // 现金余额只在重新连接账户时重读，/api/trading/status 给的是上次的缓存。
  // 充值到账后点刷新，要先重连一次，再读出入金和持仓，否则现金和总资产还是旧的。
  const reload = session.trading?.connected
    ? connectTrading(false).catch(() => undefined).then(() => loadDeposit())
    : loadDeposit();
  void reload.then(() => {
    refreshedAt.value = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  });
}

// 钱包地址是页面挂载后才从 /api/config 拿到的。整页刷新时这里第一次
// 执行地址还是空的，所以要等它出现再加载，否则页面停在空数据上不再更新。
watch(() => session.config.walletAddress, refresh, { immediate: true });
</script>

<template>
  <section class="view">
    <div class="page-heading">
      <div><h1>钱包</h1></div>
      <div class="heading-actions">
        <button class="primary" @click="open = true">充值</button>
        <button class="quiet" @click="refresh">刷新到账状态<span class="refresh-time">{{ refreshedAt }}</span></button>
      </div>
    </div>

    <div v-if="!session.config.walletAddress" class="empty">尚未设置看盘钱包地址，无法申请入金地址。</div>
    <div v-else-if="wallet.loading && !wallet.address" class="loading">正在获取数据…</div>
    <div v-else-if="wallet.error" class="error">{{ wallet.error }}</div>
    <template v-else>
      <div class="account-metrics wallet-metrics">
        <div v-for="[label, value] in metrics" :key="label" class="metric">
          <span>{{ label }}</span>
          <strong>{{ value }}</strong>
        </div>
      </div>
      <section class="data-section">
        <h2>出入金记录</h2>
        <div v-if="history.length" class="transfer-summary">
          <div><span>入金合计</span><strong>{{ money(totals.in) }}</strong></div>
          <div><span>出金合计</span><strong>{{ money(totals.out) }}</strong></div>
          <div><span>净入金</span><strong>{{ money(totals.in - totals.out) }}</strong></div>
          <div>
            <span>跨链费用</span>
            <strong>{{ totals.feeBase > 0 ? money(totals.fee) + " · " + number((totals.fee / totals.feeBase) * 100, 2) + "%" : "—" }}</strong>
          </div>
        </div>
        <p v-if="!history.length" class="inline-note">还没有出入金记录。</p>
        <a-table
          v-else
          :columns="transferColumns"
          :data-source="history"
          :pagination="false"
          :row-key="transferKey"
          size="small"
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'time'">{{ record.timestamp ? date(record.timestamp) : "—" }}</template>
            <template v-else-if="column.key === 'direction'">{{ record.type === "WITHDRAWAL" ? "出金" : "入金" }}</template>
            <template v-else-if="column.key === 'sent'">{{ record.sentAmount === null ? "—" : money(record.sentAmount) }}</template>
            <template v-else-if="column.key === 'received'">{{ record.usdcSize === null ? "确认中" : money(record.usdcSize) }}</template>
            <template v-else-if="column.key === 'fee'">{{ feeOf(record) === null ? "—" : money(feeOf(record)) }}</template>
            <template v-else-if="column.key === 'rate'">{{ feeOf(record) === null || !record.sentAmount ? "—" : number((feeOf(record)! / record.sentAmount) * 100, 2) + "%" }}</template>
            <template v-else-if="column.key === 'status'">
              <span :class="'status ' + (record.status === 'FAILED' ? 'down' : record.pending ? 'warn' : 'up')">
                {{ record.pending ? (STATUS[record.status] ?? record.status) : "已入账" }}
              </span>
            </template>
          </template>
        </a-table>
      </section>
    </template>

    <DepositDialog v-model:open="open" />
  </section>
</template>
