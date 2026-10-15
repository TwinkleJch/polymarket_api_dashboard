import { reactive } from "vue";

import { api } from "../api";
import type { BridgeTransaction, DepositAsset, Page, Position, Readiness, TradingStatus, Transfer } from "../types";

export const wallet = reactive({
  assets: [] as DepositAsset[],
  address: "",
  transactions: [] as BridgeTransaction[],
  transfers: [] as Transfer[],
  /** 持仓市值、成本、盈亏。null 表示这份数据没取到。 */
  positions: null as { value: number; cost: number; pnl: number } | null,
  /** 现金、可用、挂单占用。null 表示交易账户没连上。 */
  funds: null as { balance: number; available: number; reserved: number } | null,
  error: "",
  loading: false,
});

function fundsOf(readiness: Readiness | null | undefined): { balance: number; available: number; reserved: number } | null {
  if (!readiness) return null;
  return {
    balance: readiness.balance,
    available: readiness.availableBalance,
    reserved: Math.max(0, readiness.balance - readiness.availableBalance),
  };
}

export async function loadDeposit(): Promise<void> {
  wallet.loading = true;
  wallet.error = "";
  try {
    // 四个一起等。净亏损要拿现金余额和持仓市值对冲净入金，
    // 少任何一份先算都会出错误的数，所以到齐了一起更新。
    const [deposit, transfers, positions, trading] = await Promise.all([
      api<{ assets?: DepositAsset[]; addresses?: { evm?: string }; transactions?: BridgeTransaction[] }>("/api/deposit"),
      api<Page<Transfer>>("/api/transfers"),
      api<{ open?: Position[] }>("/api/positions").catch(() => null),
      api<TradingStatus>("/api/trading/status").catch(() => null),
    ]);
    const open = positions?.open ?? [];
    wallet.positions = positions
      ? {
          value: open.reduce((sum, position) => sum + Number(position.currentValue ?? 0), 0),
          cost: open.reduce((sum, position) => sum + Number(position.totalCost ?? 0), 0),
          pnl: open.reduce((sum, position) => sum + Number(position.unrealizedPnl ?? 0), 0),
        }
      : null;
    wallet.funds = fundsOf(trading?.readiness);
    wallet.assets = deposit.assets ?? [];
    wallet.address = deposit.addresses?.evm ?? "";
    wallet.transactions = deposit.transactions ?? [];
    wallet.transfers = transfers.data ?? [];
  } catch (error) {
    wallet.error = error instanceof Error ? error.message : String(error);
  } finally {
    wallet.loading = false;
  }
}
