import { reactive } from "vue";

import { api } from "../api";
import { readSaved, save } from "../format";
import { toast } from "./session";
import type { Category, EventItem, Page } from "../types";

interface Browse {
  subtag?: unknown;
  recurrence?: unknown;
  category?: unknown;
  query?: unknown;
  sort?: unknown;
  deadline?: unknown;
}

const browse = readSaved<Browse>("poly:browse:v2", {});
const SORTS = ["volume24hr", "volume", "liquidity", "createdAt", "endDate", "startDate"];
const RECURRENCES = ["none", "all", "daily", "weekly", "monthly", "annual"];
const DEADLINES = ["", "2026-11-01", "2026-12-01", "2027-01-01"];

export const markets = reactive({
  category: typeof browse.category === "string" ? browse.category : "new",
  subtag: typeof browse.subtag === "string" ? browse.subtag : "",
  recurrence: RECURRENCES.includes(String(browse.recurrence)) ? String(browse.recurrence) : "none",
  query: typeof browse.query === "string" ? browse.query : "",
  sort: SORTS.includes(String(browse.sort)) ? String(browse.sort) : "volume24hr",
  deadline: DEADLINES.includes(String(browse.deadline)) ? String(browse.deadline) : "2026-11-01",
  events: [] as EventItem[],
  hasMore: false,
  cursor: null as string | null,
  page: 1,
  loading: false,
  error: "",
  categories: [
    { slug: "all", label: "热门" },
    { slug: "new", label: "最新" },
  ] as Category[],
  subcategories: [] as Category[],
  categorySource: "",
  categorySourceUrl: "",
  notice: "",
  updatedAt: "",
});

let listGeneration = 0;

function remember(): void {
  save("poly:browse:v2", {
    subtag: markets.subtag,
    recurrence: markets.recurrence,
    category: markets.category,
    query: markets.query,
    sort: markets.sort,
    deadline: markets.deadline,
  });
}

function beforeDeadline(event: EventItem, deadline: string): boolean {
  if (!deadline) return true;
  const time = Date.parse(event.endDate ?? "");
  return Number.isFinite(time) && time < Date.parse(deadline + "T00:00:00Z");
}

export async function loadMarkets(reset: boolean, favorites: { slug: string }[] | null): Promise<void> {
  remember();
  const generation = ++listGeneration;
  if (reset) {
    markets.cursor = null;
    markets.page = 1;
    markets.loading = true;
    markets.error = "";
  }
  try {
    let events: EventItem[];
    let hasMore = false;
    if (favorites) {
      const results = await Promise.allSettled(
        favorites.map((item) => api<EventItem>("/api/event?slug=" + encodeURIComponent(item.slug))),
      );
      events = results
        .filter((result): result is PromiseFulfilledResult<EventItem> => result.status === "fulfilled")
        .map((result) => result.value)
        .filter((event) => beforeDeadline(event, markets.deadline));
      const failed = results.filter((result) => result.status === "rejected").length;
      if (failed) toast(failed + " 个自选市场加载失败，收藏已保留，请刷新重试");
    } else if (markets.query) {
      const data = await api<Page<EventItem> & { events?: EventItem[] }>(
        "/api/search?" + new URLSearchParams({ q: markets.query, page: String(markets.page) }),
      );
      events = (data.events ?? []).filter((event) => beforeDeadline(event, markets.deadline));
      if (generation === listGeneration && data.notice) markets.notice = data.notice;
      hasMore = data.pagination?.hasMore ?? data.pagination?.has_more ?? events.length === 24;
    } else {
      const data = await api<{ events: EventItem[]; hasMore: boolean; nextCursor: string | null }>(
        "/api/markets?" +
          new URLSearchParams({
            limit: "24",
            category: markets.category,
            recurrence: markets.recurrence,
            ...(markets.cursor ? { cursor: markets.cursor } : {}),
            order: markets.sort,
            ...(markets.subtag ? { tag: markets.subtag } : {}),
            ...(markets.deadline ? { endBefore: markets.deadline } : {}),
          }),
      );
      events = data.events;
      hasMore = data.hasMore;
      if (generation === listGeneration) markets.cursor = data.nextCursor;
    }
    if (generation !== listGeneration) return;
    markets.events = reset
      ? events
      : [...new Map([...markets.events, ...events].map((event) => [event.id, event])).values()];
    markets.hasMore = hasMore;
    markets.page++;
    markets.updatedAt = new Date().toLocaleTimeString("zh-CN");
  } catch (error) {
    if (generation === listGeneration) {
      const message = error instanceof Error ? error.message : String(error);
      if (reset) markets.error = message;
      else toast(message);
    }
  } finally {
    if (generation === listGeneration) markets.loading = false;
  }
}

export async function loadCategories(): Promise<void> {
  try {
    const data = await api<{ items: Category[]; sourceUrl: string; updatedAt: string }>("/api/categories");
    markets.categories = data.items;
    markets.categorySourceUrl = data.sourceUrl;
    markets.categorySource =
      "官网分组 · " +
      new Date(data.updatedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    void loadSubcategories();
  } catch (error) {
    toast("官网分组加载失败：" + (error instanceof Error ? error.message : ""));
  }
}

export async function loadSubcategories(): Promise<void> {
  const category = markets.category;
  try {
    const tags = await api<Category[]>("/api/category-tags?category=" + encodeURIComponent(category));
    if (markets.category !== category) return;
    markets.subcategories = tags;
  } catch {
    if (markets.category === category) markets.subcategories = [];
  }
}
