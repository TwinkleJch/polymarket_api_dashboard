import { reactive } from "vue";

import { api } from "../api";
import type { BridgeTransaction, DepositAsset, Page, Transfer } from "../types";

export const wallet = reactive({
  assets: [] as DepositAsset[],
  address: "",
  transactions: [] as BridgeTransaction[],
  transfers: [] as Transfer[],
  error: "",
  loading: false,
});

export async function loadDeposit(): Promise<void> {
  wallet.loading = true;
  wallet.error = "";
  try {
    const [deposit, transfers] = await Promise.all([
      api<{ assets?: DepositAsset[]; addresses?: { evm?: string }; transactions?: BridgeTransaction[] }>("/api/deposit"),
      api<Page<Transfer>>("/api/transfers"),
    ]);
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
