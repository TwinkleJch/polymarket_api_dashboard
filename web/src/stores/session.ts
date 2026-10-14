import { reactive } from "vue";

import { api, post } from "../api";
import { readSaved, save } from "../format";
import type { TradingStatus } from "../types";

interface Favorite {
  slug: string;
  title: string;
}

const savedFavorites = readSaved<Favorite[]>("poly:favorites", []);

export const session = reactive({
  locale: (readSaved("poly:locale", "zh") as string) === "en" ? "en" : "zh",
  theme: (readSaved("poly:theme:v2", "light") as string) === "dark" ? "dark" : "light",
  favorites: (Array.isArray(savedFavorites) ? savedFavorites : [])
    .filter((item) => item && typeof item.slug === "string")
    .slice(0, 300) as Favorite[],
  config: { walletAddress: null as string | null, csrfToken: "" },
  trading: null as TradingStatus | null,
  portfolio: null as number | null,
  cash: null as number | null,
  connected: false,
  /** 当前订阅的 token。空字符串表示不订阅。由路由守卫维护。 */
  token: "",
  toast: "",
  /** 设置弹窗的开关。顶栏和详情页的下单面板都要打开它。 */
  settingsOpen: false,
});

let toastTimer = 0;
export function toast(message: string): void {
  session.toast = message;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    session.toast = "";
  }, 6000);
}

export function isFavorite(slug: string): boolean {
  return session.favorites.some((item) => item.slug === slug);
}

export function toggleFavorite(event: { slug: string; title: string }): void {
  if (isFavorite(event.slug)) {
    session.favorites = session.favorites.filter((item) => item.slug !== event.slug);
  } else {
    if (session.favorites.length >= 300) {
      toast("自选最多保存 300 个事件");
      return;
    }
    session.favorites.push({ slug: event.slug, title: event.title });
  }
  if (!save("poly:favorites", session.favorites)) toast("浏览器存储不可用，本次收藏无法持久保存");
}

export function setTheme(theme: "light" | "dark"): void {
  session.theme = theme;
  document.documentElement.dataset.theme = theme;
  save("poly:theme:v2", theme);
}

export async function refreshTrading(): Promise<void> {
  try {
    session.trading = await api<TradingStatus>("/api/trading/status");
  } catch (error) {
    session.trading = {
      configured: false,
      enabled: false,
      connected: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

let fundsLoading = false;
export async function loadHeaderFunds(): Promise<void> {
  if (fundsLoading) return;
  fundsLoading = true;
  try {
    const [positions, trading] = await Promise.all([
      api<{ open?: { currentValue?: number }[] }>("/api/positions").catch(() => null),
      api<TradingStatus>("/api/trading/status").catch(() => null),
    ]);
    const readiness = trading?.readiness;
    const positionValue = (positions?.open ?? []).reduce(
      (sum, position) => sum + Number(position.currentValue ?? 0),
      0,
    );
    session.portfolio = readiness && positions ? readiness.balance + positionValue : null;
    session.cash = readiness ? readiness.balance : null;
  } finally {
    fundsLoading = false;
  }
}

/** 现金只在 connect 里返回。提交或撤单之后必须重新连一次，不能用缓存余额。 */
export async function connectTrading(interactive = true): Promise<void> {
  try {
    session.trading = await post<TradingStatus>("connect");
    if (interactive) toast("账户检查完成");
    void loadHeaderFunds();
  } catch (error) {
    await refreshTrading();
    if (session.trading) {
      session.trading.error = error instanceof Error ? error.message : String(error);
    }
    if (!interactive) toast("交易账户连接失败：" + (error instanceof Error ? error.message : ""));
    throw error;
  }
}
