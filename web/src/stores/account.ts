import { reactive } from "vue";

import { api } from "../api";
import type { Activity, Order, Page, Position, Trade } from "../types";

export const account = reactive({
  positions: [] as Position[],
  redeemable: [] as Position[],
  error: "",
  orders: [] as Order[],
  ordersError: "",
  activity: [] as Activity[],
  activityCursor: null as string | null,
  activityError: "",
  trades: [] as Trade[],
  tradesCursor: null as string | null,
  tradesError: "",
});

const orderTitles = new Map<string, string>();

/** 后端已按条件补齐标题，没补齐的才退回持仓里的标题。 */
export function orderTitle(order: Order): string {
  if (order.title) {
    orderTitles.set(order.conditionId, order.title);
    return order.title;
  }
  const position = account.positions.find((item) => item.conditionId === order.conditionId);
  if (position?.title) orderTitles.set(order.conditionId, position.title);
  return orderTitles.get(order.conditionId) ?? "";
}

let accountRefreshing = false;
export async function loadAccount(limit: number = 500): Promise<void> {
  if (accountRefreshing) return;
  accountRefreshing = true;
  try {
    const data = await api<{ open?: Position[]; redeemable?: Position[] }>(
      "/api/positions" + (limit !== 500 ? `?limit=${limit}` : "")
    );
    account.positions = data.open ?? [];
    account.redeemable = data.redeemable ?? [];
    account.error = "";
  } catch (error) {
    account.error = error instanceof Error ? error.message : String(error);
  } finally {
    accountRefreshing = false;
  }
}

let ordersRefreshing = false;
export async function loadOrders(connected: boolean): Promise<void> {
  if (ordersRefreshing) return;
  ordersRefreshing = true;
  try {
    if (!connected) {
      account.orders = [];
      account.ordersError = "连接交易账户后查看当前签名账户的挂单。";
    } else {
      account.orders = await api<Order[]>("/api/trading/orders");
      account.ordersError = "";
    }
  } catch (error) {
    account.ordersError = error instanceof Error ? error.message : String(error);
  } finally {
    ordersRefreshing = false;
  }
}

let activityRequest: { reset: boolean; promise: Promise<void> } | null = null;

export function loadActivity(reset: boolean): Promise<void> {
  if (activityRequest) {
    // 同一页只请求一次，刷新和翻页交错时等游标更新后再读。
    if (activityRequest.reset === reset) return activityRequest.promise;
    return activityRequest.promise.then(() => loadActivity(reset));
  }
  const cursor = reset ? null : account.activityCursor;
  if (!reset && !cursor) return Promise.resolve();
  const promise = readActivityPage(cursor).finally(() => {
    activityRequest = null;
  });
  activityRequest = { reset, promise };
  return promise;
}

async function readActivityPage(cursor: string | null): Promise<void> {
  try {
    const page = await api<Page<Activity>>(
      "/api/activity" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : ""),
    );
    account.activity = cursor ? [...account.activity, ...page.data] : page.data;
    account.activityCursor = page.hasMore ? (page.nextCursor ?? null) : null;
    account.activityError = "";
  } catch (error) {
    account.activityError = error instanceof Error ? error.message : String(error);
  }
}

let tradesLoading = false;
export async function loadTrades(reset: boolean): Promise<void> {
  if (tradesLoading) return;
  tradesLoading = true;
  try {
    const page = await api<Page<Trade>>(
      "/api/trades" + (!reset && account.tradesCursor ? "?cursor=" + encodeURIComponent(account.tradesCursor) : ""),
    );
    account.trades = reset ? page.data : [...account.trades, ...page.data];
    account.tradesCursor = page.nextCursor ?? null;
    account.tradesError = "";
  } catch (error) {
    account.tradesError = error instanceof Error ? error.message : String(error);
  } finally {
    tradesLoading = false;
  }
}
