/**
 * Gamma API —— 市场与事件发现。
 *
 * 无需认证。这是「浏览全市场」的数据源：列表、分类、搜索、市场详情。
 *
 * ⚠️ 这个 API 最大的坑：`outcomes`、`clobTokenIds`、`outcomePrices` 这几个字段
 * 返回的是「字符串形式的 JSON 数组」，也就是要解析两次：
 *
 *     "outcomes": "[\"Yes\", \"No\"]"        ← 字符串，不是数组
 *
 * 直接当数组用会静默拿到错误结果（字符串有 length，遍历会得到字符），
 * 所以这里统一走 parseJsonArray 处理，并且同时容忍已经解析好的情况
 * （不同端点的行为不一致，别假设）。
 *
 * 另一个坑：`outcomes[i]` 与 `clobTokenIds[i]` 是靠**下标对应**的，
 * 没有 id 关联。所以必须成对解析，不能分别过滤后再拼。
 */

import { ENDPOINTS } from './config.js';
import { requestJson } from './http.js';
import { logger } from './logger.js';

const log = logger.child('gamma');

/** Gamma 返回的原始市场对象。只列出我们用到的字段，其余透传。 */
export interface GammaMarket {
  id: string;
  question: string;
  slug: string;
  conditionId: string;
  /** 双重编码的字符串，用 parseOutcomes 解析。 */
  outcomes: string | string[];
  /** 双重编码的字符串，用 parseTokenIds 解析。 */
  clobTokenIds: string | string[];
  /** 双重编码的字符串，与 outcomes 同序。 */
  outcomePrices?: string | string[];
  bestBid?: number | null;
  bestAsk?: number | null;
  lastTradePrice?: number | null;
  spread?: number | null;
  volume?: string | number | null;
  volumeNum?: number | null;
  volume24hr?: number | null;
  liquidity?: string | number | null;
  startDate?: string | null;
  endDate?: string | null;
  closed?: boolean;
  active?: boolean;
  archived?: boolean;
  acceptingOrders?: boolean;
  /** 最小价格增量。下单价格必须是它的整数倍。 */
  orderPriceMinTickSize?: number | null;
  /** 最小下单股数。 */
  orderMinSize?: number | null;
  /** 负风险市场：Exchange 合约地址不同，签名时要换。 */
  negRisk?: boolean | null;
  negRiskOther?: boolean | null;
  groupItemTitle?: string | null;
  description?: string | null;
  icon?: string | null;
  image?: string | null;
  resolutionSource?: string | null;
  umaEndDate?: string | null;
  [key: string]: unknown;
}

/** Gamma 返回的原始事件对象。一个事件包含一个或多个市场。 */
export interface GammaEvent {
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  ticker?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  creationDate?: string | null;
  closed?: boolean;
  active?: boolean;
  archived?: boolean;
  featured?: boolean;
  restricted?: boolean;
  liquidity?: string | number | null;
  volume?: string | number | null;
  volume24hr?: number | null;
  volume1wk?: number | null;
  volume1mo?: number | null;
  openInterest?: number | null;
  commentCount?: number | null;
  /** 负风险事件：其下所有市场都是负风险市场。 */
  negRisk?: boolean;
  negRiskAugmented?: boolean;
  enableNegRisk?: boolean;
  image?: string | null;
  icon?: string | null;
  markets?: GammaMarket[];
  tags?: GammaTag[];
  [key: string]: unknown;
}

export interface GammaTag {
  id: string;
  label: string;
  slug: string;
  forceShow?: boolean;
  publishedAt?: string;
  [key: string]: unknown;
}

export interface SearchResult {
  events: GammaEvent[];
  tags: GammaTag[];
  profiles: unknown[];
  pagination?: Record<string, unknown>;
}

/**
 * 解析 Gamma 的双重编码数组字段。
 *
 * 容忍三种形态：真正的数组、JSON 字符串、以及坏数据（返回空数组）。
 * 宁可返回空数组也不抛错 —— 一个市场的字段异常不该让整页崩掉。
 */
export function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== 'string') return [];
  const trimmed = value.trim();
  if (trimmed === '') return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed.map(String);
    return [];
  } catch {
    // 万一是单个裸值而非 JSON，也认了
    return [trimmed];
  }
}

/** 一个 outcome 及其对应的 token ID。 */
export interface OutcomeToken {
  /** 结果名，通常是 "Yes" / "No"，也可能是队名等自定义值。 */
  outcome: string;
  /** CLOB 里的 token ID。下单和订阅盘口都用它。 */
  tokenId: string;
  /** 当前价格，如果市场提供了的话。 */
  price?: number;
  outcomeIndex: number;
}

/**
 * 取出市场的所有 outcome/token 对。
 *
 * 严格按下标配对 —— 这是两个数组唯一的关联方式，任何过滤都会破坏对应关系。
 */
export function getOutcomeTokens(market: GammaMarket): OutcomeToken[] {
  const outcomes = parseJsonArray(market.outcomes);
  const tokenIds = parseJsonArray(market.clobTokenIds);
  const prices = parseJsonArray(market.outcomePrices);

  if (outcomes.length !== tokenIds.length) {
    log.warn(
      `市场 ${market.slug ?? market.conditionId} 的 outcomes(${outcomes.length}) 与 ` +
        `clobTokenIds(${tokenIds.length}) 长度不一致，按较短的一方截断`,
    );
  }

  const n = Math.min(outcomes.length, tokenIds.length);
  const result: OutcomeToken[] = [];
  for (let i = 0; i < n; i++) {
    const outcome = outcomes[i];
    const tokenId = tokenIds[i];
    if (outcome === undefined || tokenId === undefined) continue;
    const priceRaw = prices[i];
    result.push({
      outcome,
      tokenId,
      outcomeIndex: i,
      ...(priceRaw === undefined ? {} : { price: Number.parseFloat(priceRaw) }),
    });
  }
  return result;
}

/**
 * 找某个 outcome 的 token ID。
 *
 * 找不到返回 undefined 而不是抛错 —— 调用方自己决定是报错还是跳过。
 */
export function findTokenId(market: GammaMarket, outcome: string): string | undefined {
  const target = outcome.toLowerCase();
  return getOutcomeTokens(market).find((t) => t.outcome.toLowerCase() === target)?.tokenId;
}

/** 便捷方法：拿 YES token。二元市场里 outcome[0] 就是 Yes。 */
export function yesTokenId(market: GammaMarket): string | undefined {
  return findTokenId(market, 'yes');
}

/** 便捷方法：拿 NO token。 */
export function noTokenId(market: GammaMarket): string | undefined {
  return findTokenId(market, 'no');
}

/** 排序维度。对应 Gamma 的 order 参数。 */
export type MarketSort =
  | 'volume24hr'
  | 'volume'
  | 'liquidity'
  | 'startDate'
  | 'endDate'
  | 'createdAt'
  | 'competitive';

export interface ListEventsOptions {
  /** 只返回未关闭的。默认 true。 */
  activeOnly?: boolean;
  /** 只返回可下单的（acceptingOrders）。 */
  tradeableOnly?: boolean;
  /** 按标签 slug 过滤。 */
  tagSlug?: string;
  /** 按标签 id 过滤。 */
  tagId?: string;
  /** 排序字段。 */
  order?: MarketSort;
  /** 升序还是降序，默认降序。 */
  ascending?: boolean;
  limit?: number;
  offset?: number;
  /** 只返回精选事件。 */
  featured?: boolean;
  /** 排除某个标签。 */
  excludeTagId?: string;
}

/**
 * 列出事件（每个事件含其下所有市场）。
 *
 * 这是浏览全市场的主入口 —— Gamma 的粒度是「事件」，一个事件下可能挂多个市场
 * （比如「Kraken 2025 年会不会 IPO」下面有 7 个市场）。
 * 官网的市场列表页就是这么组织的。
 */
export async function listEvents(options: ListEventsOptions = {}): Promise<GammaEvent[]> {
  const {
    activeOnly = true,
    tradeableOnly = false,
    tagSlug,
    tagId,
    order = 'volume24hr',
    ascending = false,
    limit = 50,
    offset = 0,
    featured,
    excludeTagId,
  } = options;

  const query: Record<string, string | number | boolean | undefined> = {
    limit,
    offset,
    order,
    ascending,
    ...(activeOnly ? { closed: false } : {}),
    ...(tradeableOnly ? { active: true } : {}),
    ...(tagSlug === undefined ? {} : { tag_slug: tagSlug }),
    ...(tagId === undefined ? {} : { tag_id: tagId }),
    ...(featured === undefined ? {} : { featured }),
    ...(excludeTagId === undefined ? {} : { exclude_tag_id: excludeTagId }),
  };

  return requestJson<GammaEvent[]>(`${ENDPOINTS.gamma}/events`, { query });
}

/**
 * 列出市场（扁平的市场列表，不按事件分组）。
 *
 * ⚠️ 注意限流差异：`/markets` 是 300 req/10s，而 `/events` 是 500 req/10s。
 * 如果需要遍历大量市场，走 /events 更宽松。
 */
export async function listMarkets(options: ListEventsOptions = {}): Promise<GammaMarket[]> {
  const {
    activeOnly = true,
    tradeableOnly = false,
    tagSlug,
    tagId,
    order = 'volume24hr',
    ascending = false,
    limit = 50,
    offset = 0,
  } = options;

  const query: Record<string, string | number | boolean | undefined> = {
    limit,
    offset,
    order,
    ascending,
    ...(activeOnly ? { closed: false } : {}),
    ...(tradeableOnly ? { active: true } : {}),
    ...(tagSlug === undefined ? {} : { tag_slug: tagSlug }),
    ...(tagId === undefined ? {} : { tag_id: tagId }),
  };

  return requestJson<GammaMarket[]>(`${ENDPOINTS.gamma}/markets`, { query });
}

/** 按 id 取单个事件。 */
export async function getEventById(id: string, locale = 'en'): Promise<GammaEvent> {
  return requestJson<GammaEvent>(`${ENDPOINTS.gamma}/events/${encodeURIComponent(id)}`, { query: { locale } });
}

/** 按 slug 取单个事件。 */
export async function getEventBySlug(slug: string, locale = 'en'): Promise<GammaEvent> {
  const events = await requestJson<GammaEvent[]>(`${ENDPOINTS.gamma}/events`, {
    query: { slug, locale },
  });
  const first = events[0];
  if (first === undefined) throw new Error(`找不到 slug 为 ${slug} 的事件`);
  return first;
}

/** 按 slug 取单个市场。 */
export async function getMarketBySlug(slug: string, locale = 'en'): Promise<GammaMarket> {
  const markets = await requestJson<GammaMarket[]>(`${ENDPOINTS.gamma}/markets`, {
    query: { slug, locale },
  });
  const first = markets[0];
  if (first === undefined) throw new Error(`找不到 slug 为 ${slug} 的市场`);
  return first;
}

/**
 * 按 conditionId 取市场。
 *
 * conditionId 是链上标识，来自持仓数据，是做「按持仓反查市场」的关键。
 */
export async function getMarketByConditionId(conditionId: string, locale = 'en'): Promise<GammaMarket> {
  const markets = await requestJson<GammaMarket[]>(`${ENDPOINTS.gamma}/markets`, {
    query: { condition_ids: conditionId, locale },
  });
  const first = markets[0];
  if (first === undefined) throw new Error(`找不到 conditionId 为 ${conditionId} 的市场`);
  return first;
}

/**
 * 按 token ID 反查市场。
 *
 * ⚠️ Gamma 不支持直接按 clobTokenIds 查询，所以这里必须拉一批市场
 * 然后在本地比对。这意味着它会消耗一次列表请求，不适合高频调用。
 * 高频场景应该在本地维护 tokenId → market 的缓存。
 */
export async function findMarketByTokenId(
  tokenId: string,
  scanLimit = 500,
): Promise<GammaMarket | undefined> {
  const markets = await listMarkets({ limit: scanLimit, activeOnly: false });
  return markets.find((m) => parseJsonArray(m.clobTokenIds).includes(tokenId));
}

/** 搜索市场与事件。 */
export async function search(
  query: string,
  options: { limitPerType?: number; page?: number; eventsStatus?: 'active' | 'closed' | 'all'; locale?: 'zh' | 'en' } = {},
): Promise<SearchResult> {
  const { limitPerType = 10, page = 1, eventsStatus, locale = 'en' } = options;
  const result = await requestJson<Partial<SearchResult>>(
    `${ENDPOINTS.gamma}/search-v2`,
    {
      query: {
        q: query,
        locale,
        type: 'events',
        optimized: false,
        limit_per_type: limitPerType,
        page,
        ...(eventsStatus === undefined ? {} : { events_status: eventsStatus }),
      },
    },
  );
  return {
    events: result.events ?? [],
    tags: result.tags ?? [],
    profiles: result.profiles ?? [],
    ...(result.pagination === undefined ? {} : { pagination: result.pagination }),
  };
}

/**
 * 列出所有标签（分类）。
 *
 * 这是全量标签库，并非官网导航。注意标签数量很大且质量参差
 * （有 'product marekt fit' 这种拼写错误的），展示时需要过滤。
 */
export async function listTags(options: { limit?: number; offset?: number } = {}): Promise<GammaTag[]> {
  const { limit = 100, offset = 0 } = options;
  return requestJson<GammaTag[]>(`${ENDPOINTS.gamma}/tags`, {
    query: { limit, offset },
  });
}

/**
 * 全量拉取所有事件（自动翻页）。
 *
 * ⚠️ 谨慎使用：`/events` 限流 500 req/10s，每次最多 500 条。
 * 全市场有数万个事件，全量拉取需要几十次请求且数据量大。
 * 只适合做一次性快照或本地建索引，不要放进轮询循环。
 */
export async function fetchAllEvents(options: {
  pageSize?: number;
  maxPages?: number;
  onProgress?: (fetched: number) => void;
} = {}): Promise<GammaEvent[]> {
  const { pageSize = 500, maxPages = 100, onProgress } = options;
  const all: GammaEvent[] = [];

  for (let page = 0; page < maxPages; page++) {
    const batch = await listEvents({
      limit: pageSize,
      offset: page * pageSize,
      activeOnly: false,
      order: 'volume24hr',
    });
    all.push(...batch);
    onProgress?.(all.length);
    if (batch.length < pageSize) break;
  }

  return all;
}
