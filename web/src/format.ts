export const number = (value: unknown, digits = 2): string =>
  Number.isFinite(Number(value)) && value !== null && value !== undefined
    ? Number(value).toLocaleString("zh-CN", {
        maximumFractionDigits: digits,
        minimumFractionDigits: 0,
      })
    : "--";

export const money = (value: unknown): string => "$" + number(value);

export const cents = (value: unknown): string =>
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? "--"
    : number(Number(value) * 100, 2) + "¢";

export const pct = (value: unknown): string =>
  value === null || value === undefined || !Number.isFinite(Number(value))
    ? "--"
    : number(Number(value) * 100, 1) + "%";

export const compact = (value: unknown): string => {
  const n = Number(value);
  return n >= 1e6 ? number(n / 1e6, 2) + "m" : n >= 1e3 ? number(n / 1e3, 1) + "k" : number(n);
};

export const date = (value: unknown): string => {
  const parsed = new Date(typeof value === "number" ? value * 1000 : (value as string));
  return Number.isNaN(parsed.getTime())
    ? "--"
    : parsed.toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
};

/** gamma 的数组字段有时是 JSON 字符串。 */
export function arr(value: unknown): string[] {
  try {
    const parsed = Array.isArray(value) ? value : JSON.parse((value as string) ?? "[]");
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function safeUrl(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    return ["https:", "http:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function sideClass(value: unknown): string {
  const key = String(value).toLowerCase();
  if (key === "yes" || key === "up" || key === "over") return "up";
  if (key === "no" || key === "down" || key === "under") return "down";
  return "";
}

const OUTCOMES: Record<string, string> = {
  yes: "是",
  no: "否",
  up: "上涨",
  down: "下跌",
  draw: "平局",
  over: "高于",
  under: "低于",
};

export function outcomeLabel(value: unknown, locale: string): string {
  const text = String(value ?? "");
  return locale === "zh" ? (OUTCOMES[text.toLowerCase()] ?? text) : text;
}

/** 官网分组名的日期空格不统一，数字和年月日之间的空格两个方向都去掉。 */
export function marketLabel(market: { groupItemTitle?: string; question?: string }, single: boolean, eventTitle?: string): string {
  const label = market.groupItemTitle || (single ? eventTitle : market.question);
  return String(label ?? "")
    .replace(/(\d)\s+([年月日时分秒])/g, "$1$2")
    .replace(/([年月日时分秒])\s+(\d)/g, "$1$2");
}

export function feeText(schedule?: { rate?: number; takerOnly?: boolean }): string {
  const rate = Number(schedule?.rate);
  if (!Number.isFinite(rate) || rate <= 0) return "免手续费";
  const who = schedule?.takerOnly === false ? "挂单与吃单均收费" : "仅吃单收费";
  return "费率 " + Number((rate * 100).toFixed(2)) + "% · " + who;
}

export function shortAddress(value: string | null | undefined): string {
  return value ? value.slice(0, 6) + "…" + value.slice(-4) : "账户设置";
}

export function readSaved<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T) ?? fallback;
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export interface RecentMarket {
  eventSlug: string;
  eventTitle: string;
  /** 打开时选中的具体市场。一个事件下有多个选项时，点回来落到这个选项。 */
  marketId: string;
  /** 打开那一刻的成交量和流动性，都是整个事件的数。没有则是当时没取到。 */
  volume: number | null;
  volume24hr: number | null;
  volume1wk: number | null;
  liquidity: number | null;
  openedAt: number;
}

const RECENT_LIMIT = 100;

/** 最近打开的市场，新的在前，一个事件只留一条。只记在这台浏览器上。 */
export function recentMarkets(): RecentMarket[] {
  const saved = readSaved<unknown>("poly:recent", []);
  if (!Array.isArray(saved)) return [];
  return saved
    .filter(
      (item): item is RecentMarket =>
        !!item && typeof item.eventSlug === "string" && typeof item.marketId === "string",
    )
    .map((item) => ({
      ...item,
      // 旧记录没有这几个字段，补成 null，表格里显示成“—”。
      volume: typeof item.volume === "number" ? item.volume : null,
      volume24hr: typeof item.volume24hr === "number" ? item.volume24hr : null,
      volume1wk: typeof item.volume1wk === "number" ? item.volume1wk : null,
      liquidity: typeof item.liquidity === "number" ? item.liquidity : null,
    }));
}

export function rememberMarket(entry: RecentMarket): void {
  const next = [entry, ...recentMarkets().filter((item) => item.eventSlug !== entry.eventSlug)].slice(0, RECENT_LIMIT);
  save("poly:recent", next);
}
