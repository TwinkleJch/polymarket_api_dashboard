<script setup lang="ts">
import { computed, ref } from "vue";

import DataTable from "../components/DataTable.vue";
import DepositDialog from "../components/DepositDialog.vue";
import { date, money, number } from "../format";
import { account } from "../stores/account";
import { session } from "../stores/session";
import { loadDeposit, wallet } from "../stores/wallet";
import type { BridgeTransaction } from "../types";

const open = ref(false);
const refreshedAt = ref("");

const POLYGON = "137";
const STATUS: Record<string, string> = {
  DEPOSIT_DETECTED: "已发现转账",
  PROCESSING: "处理中",
  ORIGIN_TX_CONFIRMED: "来源链已确认",
  SUBMITTED: "已提交",
  COMPLETED: "已完成",
  FAILED: "失败",
};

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
  const readiness = session.trading?.readiness;
  const positions = account.positions;
  const reserved = readiness == null ? null : Math.max(0, readiness.balance - readiness.availableBalance);
  const positionValue = positions.reduce((sum, position) => sum + Number(position.currentValue ?? 0), 0);
  const positionCost = positions.reduce((sum, position) => sum + Number(position.totalCost ?? 0), 0);
  const positionPnl = positions.reduce((sum, position) => sum + Number(position.unrealizedPnl ?? 0), 0);
  const totalAssets = readiness ? readiness.balance + positionValue : null;
  const net = totals.value.in - totals.value.out;
  const netLoss = totalAssets === null ? null : net - totalAssets;
  return [
    ["现金余额", readiness ? money(readiness.balance) : "未连接"],
    ["挂单占用", reserved === null ? "未连接" : money(reserved)],
    ["可用余额", readiness ? money(readiness.availableBalance) : "未连接"],
    ["持仓市值", money(positionValue)],
    ["持仓成本", money(positionCost)],
    ["持仓盈亏", (positionPnl > 0 ? "+" : "") + money(positionPnl)],
    ["总资产", totalAssets === null ? "—" : money(totalAssets)],
    ["净入金", money(net)],
    ["净亏损", netLoss === null ? "—" : money(netLoss)],
  ];
});

function refresh(): void {
  if (!session.config.walletAddress) return;
  void loadDeposit().then(() => {
    refreshedAt.value = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  });
}

refresh();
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
        <DataTable v-else :headers="['时间', '方向', '转出', '到账', '费用', '费率', '状态']">
          <tr v-for="(item, index) in history" :key="index">
            <td>{{ item.timestamp ? date(item.timestamp) : "—" }}</td>
            <td>{{ item.type === "WITHDRAWAL" ? "出金" : "入金" }}</td>
            <td class="num">{{ item.sentAmount === null ? "—" : money(item.sentAmount) }}</td>
            <td class="num">{{ item.usdcSize === null ? "确认中" : money(item.usdcSize) }}</td>
            <td class="num">{{ feeOf(item) === null ? "—" : money(feeOf(item)) }}</td>
            <td class="num">{{ feeOf(item) === null || !item.sentAmount ? "—" : number((feeOf(item)! / item.sentAmount) * 100, 2) + "%" }}</td>
            <td>
              <span :class="'status ' + (item.status === 'FAILED' ? 'down' : item.pending ? 'warn' : 'up')">
                {{ item.pending ? (STATUS[item.status] ?? item.status) : "已入账" }}
              </span>
            </td>
          </tr>
        </DataTable>
      </section>
    </template>

    <DepositDialog v-model:open="open" />
  </section>
</template>
