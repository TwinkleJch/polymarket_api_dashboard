import { ENDPOINTS } from "./config.js";
import { requestJson, requestRaw } from "./http.js";
import {
  search,
  type GammaEvent,
  type GammaTag,
  type SearchResult,
} from "./gamma.js";

export type MarketLocale = "zh" | "en";
export interface Category {
  slug: string;
  label: string;
  href: string;
}
const website = "https://polymarket.com";
const cache = new Map<string, { expires: number; value: unknown }>();
const pending = new Map<string, Promise<unknown>>();
async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const old = cache.get(key);
  if (old && old.expires > Date.now()) return old.value as T;
  const active = pending.get(key);
  if (active) return active as Promise<T>;
  const promise = load()
    .then((value) => {
      cache.set(key, { expires: Date.now() + 300_000, value });
      return value;
    })
    .finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}
function text(value: string): string {
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .trim();
}
/** 只解析官网公开导航项，页面正文和脚本不会被执行。 */
export function parseNavigation(
  html: string,
  locale: MarketLocale,
): Category[] {
  const items: Category[] = [];
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    if (!/data-slot="nav-tab-item"/.test(match[1]!)) continue;
    const href = /href="([^"]+)"/.exec(match[1]!)?.[1];
    if (!href?.startsWith("/")) continue;
    const parts = href.split("/").filter(Boolean);
    if (parts[0] === "zh" || parts[0] === "en") parts.shift();
    const route = parts[0] ?? "all";
    if (["combos", "perps", "breaking"].includes(route)) continue;
    const slug =
      route === "mentions"
        ? "mention-markets"
        : route === "pop-culture" && parts[1]
          ? parts[1]
          : route;
    const label = text(match[2]!);
    if (
      !/^[a-z0-9-]+$/.test(slug) ||
      !label ||
      items.some((v) => v.slug === slug)
    )
      continue;
    items.push({ slug, label, href: website + href });
  }
  if (!items.some((v) => v.slug === "new"))
    items.splice(1, 0, {
      slug: "new",
      label: locale === "zh" ? "最新" : "New",
      href: website + (locale === "zh" ? "/zh" : "") + "/new",
    });
  return items;
}
export async function getCategories(locale: MarketLocale) {
  return cached("navigation:" + locale, async () => {
    const sourceUrl = website + (locale === "zh" ? "/zh" : "");
    const html = await requestRaw(sourceUrl, {
      timeoutMs: 15000,
      maxRetries: 1,
    });
    const items = parseNavigation(html, locale);
    if (items.length < 5) throw new Error("官网分类暂时无法读取，请稍后刷新");
    return { items, sourceUrl, updatedAt: Date.now() };
  });
}
export async function getCategoryTags(category: string, locale: MarketLocale) {
  const tag = ["new", "all"].includes(category) ? "all" : category;
  return cached("tags:" + tag + ":" + locale, () =>
    requestJson<GammaTag[]>(website + "/api/tags/filteredBySlug", {
      query: { tag, status: "active", locale },
      timeoutMs: 15000,
      maxRetries: 1,
    }),
  );
}
export function discoveryQuery(input: {
  locale: MarketLocale;
  category: string;
  tag?: string;
  order?: string;
  cursor?: string;
  limit: number;
  recurrence?: string;
  endDateMax?: string;
}) {
  const isNew = input.category === "new";
  const allowed = [
    "volume24hr",
    "volume",
    "liquidity",
    "endDate",
    "createdAt",
    "startDate",
  ];
  const order = isNew
    ? "startDate"
    : allowed.includes(input.order ?? "")
      ? input.order!
      : "volume24hr";
  const q = new URLSearchParams({
    locale: input.locale,
    limit: String(input.limit),
    closed: "false",
    order,
    ascending: String(order === "endDate"),
  });
  const tag =
    input.tag ||
    (!["new", "all"].includes(input.category) ? input.category : "");
  if (tag) q.set("tag_slug", tag);
  if (input.cursor) q.set("after_cursor", input.cursor);
  if (input.endDateMax) q.set("end_date_max", input.endDateMax);
  if (isNew) {
    if (!input.recurrence || input.recurrence === "none")
      q.append("exclude_tag_id", "101757");
    else if (input.recurrence !== "all") q.set("recurrence", input.recurrence);
    // 使用官网最新页相同的默认排除标签。
    if (!tag) {
      q.append("exclude_tag_id", "100639");
      q.append("exclude_tag_id", "102169");
    }
  }
  return q;
}
export async function listDiscoveryEvents(
  input: Parameters<typeof discoveryQuery>[0],
) {
  const result = await requestJson<{
    events: GammaEvent[];
    next_cursor?: string;
  }>(ENDPOINTS.gamma + "/events/keyset?" + discoveryQuery(input));
  return {
    events: result.events ?? [],
    hasMore: !!result.next_cursor,
    nextCursor: result.next_cursor ?? null,
  };
}

/** 账户记录只本地替换展示文案，不改 token、conditionId 和金额。 */
export async function localizeRows<
  T extends {
    eventSlug?: string;
    title?: string;
    outcome?: string;
    conditionId?: string;
  },
>(rows: T[], locale: MarketLocale): Promise<T[]> {
  if (locale === "en") return rows;
  const slugs = [
    ...new Set(rows.map((r) => r.eventSlug).filter((s): s is string => !!s)),
  ];
  const events = new Map<string, GammaEvent>();
  await Promise.all(
    Array.from({ length: Math.ceil(slugs.length / 20) }, (_, i) =>
      slugs.slice(i * 20, i * 20 + 20),
    ).map(async (batch) => {
      try {
        const key = "events:" + locale + ":" + batch.slice().sort().join(",");
        const result = await cached<{ events: GammaEvent[] }>(key, () => {
          const q = new URLSearchParams({ locale, limit: "50" });
          for (const slug of batch) q.append("slug", slug);
          return requestJson(ENDPOINTS.gamma + "/events/keyset?" + q, {
            maxRetries: 0,
            timeoutMs: 8000,
          });
        });
        for (const event of result.events ?? []) events.set(event.slug, event);
      } catch {
        /* 官方未翻译或接口暂时不可用时保留原文。 */
      }
    }),
  );
  return rows.map((row) => {
    const e = events.get(row.eventSlug ?? "");
    if (!e) return row;
    const market = e.markets?.find((m) => m.conditionId === row.conditionId);
    return {
      ...row,
      title: market?.groupItemTitle
        ? e.title + " · " + market.groupItemTitle
        : e.markets?.length === 1
          ? e.title
          : row.title,
    };
  });
}

/** 搜索返回的英文事件用官方本地化详情补全。 */
async function localizedEvents(
  events: GammaEvent[],
  locale: MarketLocale,
): Promise<GammaEvent[]> {
  if (locale === "en" || !events.length) return events;
  const q = new URLSearchParams({ locale, limit: String(events.length) });
  for (const event of events) q.append("slug", event.slug);
  try {
    const result = await requestJson<{ events: GammaEvent[] }>(
      ENDPOINTS.gamma + "/events/keyset?" + q,
      { maxRetries: 0, timeoutMs: 10000 },
    );
    const translated = new Map(result.events.map((event) => [event.id, event]));
    return events.map((event) => translated.get(event.id) ?? event);
  } catch {
    return events;
  }
}

export async function searchDiscovery(
  term: string,
  locale: MarketLocale,
  page: number,
) {
  // 官网中文补全支持中文检索；Gamma 的中文关键词检索并不可靠。
  if (/[\p{Script=Han}]/u.test(term)) {
    const result = await requestJson<SearchResult>(
      website + "/api/search-autocomplete",
      {
        method: "POST",
        body: { query: term, locale },
        maxRetries: 1,
        timeoutMs: 15000,
      },
    );
    return {
      ...result,
      events: (result.events ?? []).filter((e) => !e.closed && !e.archived),
      pagination: { hasMore: false },
      searchMode: "suggestions",
      notice:
        "中文搜索使用官网搜索建议，目前最多返回 10 个结果；可缩小关键词范围，或使用英文关键词进行完整分页搜索。",
    };
  }
  const result = await search(term, {
    locale,
    page,
    limitPerType: 24,
    eventsStatus: "active",
  });
  return { ...result, events: await localizedEvents(result.events, locale) };
}
