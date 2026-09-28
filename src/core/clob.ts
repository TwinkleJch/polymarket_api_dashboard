/**
 * CLOB API —— 订单簿、价格、历史。全部公开，无需认证。
 *
 * 实测发现的三个坑，都体现在下面的代码里：
 *
 *   1. `/price?side=` 的参数名描述的是**单子的方向**，不是**盘口的一边**：
 *        side=buy  → 返回 best_bid（0.976）
 *        side=sell → 返回 best_ask（0.987）
 *      直觉上容易反着理解，尤其在算「我买要花多少」的时候。
 *
 *   2. **数组顺序不可依赖**。实测 bids 是价格升序，asks 是价格降序，
 *      但文档没有任何承诺。所以这里一律在本地排序，不信服务端顺序。
 *
 *   3. **CLOB 用 snake_case**（asset_id / min_order_size / tick_size），
 *      而 Gamma 用 camelCase（clobTokenIds / orderMinSize）。两套命名混用，
 *      跨模块传数据时极容易取错字段，所以这里统一转成 camelCase 再往外传。
 */

import { ENDPOINTS } from './config.js';
import { requestJson } from './http.js';
import { logger } from './logger.js';

const log = logger.child('clob');

/** 盘口里的一档。 */
export interface BookLevel {
  price: number;
  size: number;
}

/** CLOB API 原始盘口响应。 */
interface RawBook {
  market: string;
  asset_id: string;
  bids: { price: string; size: string }[];
  asks: { price: string; size: string }[];
  timestamp?: string;
  hash?: string;
  min_order_size?: string | number;
  tick_size?: string | number;
  neg_risk?: boolean;
  last_trade_price?: string | number;
}

/** 归一化后的盘口。 */
export interface OrderBook {
  /** conditionId，链上市场标识。 */
  conditionId: string;
  /** token ID。 */
  tokenId: string;
  /** 买盘，按价格降序（最优买价在前）。 */
  bids: BookLevel[];
  /** 卖盘，按价格升序（最优卖价在前）。 */
  asks: BookLevel[];
  /** 最优买价，无买盘时为 undefined。 */
  bestBid: number | undefined;
  /** 最优卖价，无卖盘时为 undefined。 */
  bestAsk: number | undefined;
  /** 中间价，单边缺失时为 undefined。 */
  midpoint: number | undefined;
  /** 价差，单边缺失时为 undefined。 */
  spread: number | undefined;
  /** 这个市场允许的最小下单股数。 */
  minOrderSize: number | undefined;
  /** 最小价格增量。下单价必须是它的整数倍，否则被拒。 */
  tickSize: number | undefined;
  /** 负风险市场需要用不同的 Exchange 合约地址签名。 */
  negRisk: boolean;
  lastTradePrice: number | undefined;
  timestamp: Date | undefined;
  /** 服务端给的盘口哈希，可用于判断盘口是否变化。 */
  hash: string | undefined;
}

function toLevels(raw: { price: string; size: string }[], descending: boolean): BookLevel[] {
  const levels = raw
    .map((l) => ({ price: Number.parseFloat(l.price), size: Number.parseFloat(l.size) }))
    .filter((l) => Number.isFinite(l.price) && Number.isFinite(l.size) && l.size > 0);

  // 不信服务端顺序，自己排。买盘降序（贵在前），卖盘升序（便宜在前）。
  levels.sort((a, b) => (descending ? b.price - a.price : a.price - b.price));
  return levels;
}

function optionalNumber(value: string | number | undefined | null): number | undefined {
  if (value === undefined || value === null) return undefined;
  const n = typeof value === 'number' ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * 价格运算的精度处理。
 *
 * 浮点中间价会出现 0.010499999999999999 这种展示难看、比较时也可能出错的
 * 值。预测市场价格精度最高到 0.0001（tick size 最小 0.0001），所以统一
 * 保留 6 位小数足够覆盖所有 tick 档位，同时把浮点噪声清掉。
 */
export function roundPrice(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function normalizeBook(raw: RawBook): OrderBook {
  const bids = toLevels(raw.bids ?? [], true);
  const asks = toLevels(raw.asks ?? [], false);

  const bestBid = bids[0]?.price;
  const bestAsk = asks[0]?.price;

  const hasBoth = bestBid !== undefined && bestAsk !== undefined;

  return {
    conditionId: raw.market,
    tokenId: raw.asset_id,
    bids,
    asks,
    bestBid,
    bestAsk,
    midpoint: hasBoth ? roundPrice((bestBid + bestAsk) / 2) : undefined,
    spread: hasBoth ? roundPrice(bestAsk - bestBid) : undefined,
    minOrderSize: optionalNumber(raw.min_order_size),
    tickSize: optionalNumber(raw.tick_size),
    negRisk: raw.neg_risk === true,
    lastTradePrice: optionalNumber(raw.last_trade_price),
    timestamp:
      raw.timestamp === undefined ? undefined : new Date(Number.parseInt(raw.timestamp, 10)),
    hash: raw.hash,
  };
}

/** 取单个 token 的盘口快照。 */
export async function getOrderBook(tokenId: string): Promise<OrderBook> {
  const raw = await requestJson<RawBook>(`${ENDPOINTS.clob}/book`, {
    query: { token_id: tokenId },
  });
  return normalizeBook(raw);
}

/**
 * 批量取盘口。一次最多 500 个 token。
 *
 * 比逐个调用高效得多，是做「自选市场看板」的正确方式。
 */
export async function getOrderBooks(tokenIds: readonly string[]): Promise<OrderBook[]> {
  if (tokenIds.length === 0) return [];
  if (tokenIds.length > 500) {
    log.warn(`/books 每次最多 500 个 token，收到 ${tokenIds.length} 个，将分批`);
  }

  const books: OrderBook[] = [];
  for (let i = 0; i < tokenIds.length; i += 500) {
    const batch = tokenIds.slice(i, i + 500);
    const raw = await requestJson<RawBook[]>(`${ENDPOINTS.clob}/books`, {
      method: 'POST',
      body: batch.map((token_id) => ({ token_id })),
    });
    books.push(...raw.map(normalizeBook));
  }
  return books;
}

/** `/price` 的 side 参数：描述单子方向，不是盘口边。 */
export type PriceSide = 'buy' | 'sell';

/**
 * 取单个 token 的最优价格。
 *
 * ⚠️ 语义：side='buy' 返回 best_bid，side='sell' 返回 best_ask。
 * 也就是「如果你现在下单，对手方的最优价是多少」。
 */
export async function getPrice(tokenId: string, side: PriceSide): Promise<number | undefined> {
  const result = await requestJson<{ price: string }>(`${ENDPOINTS.clob}/price`, {
    query: { token_id: tokenId, side },
  });
  return Number.parseFloat(result.price);
}

/** 批量取最优价。 */
export async function getPrices(
  requests: readonly { tokenId: string; side: PriceSide }[],
): Promise<Map<string, number>> {
  if (requests.length === 0) return new Map();

  const out = new Map<string, number>();
  for (let i = 0; i < requests.length; i += 500) {
    const batch = requests.slice(i, i + 500);
    const raw = await requestJson<Record<string, Record<string, string>>>(
      `${ENDPOINTS.clob}/prices`,
      {
        method: 'POST',
        body: batch.map((r) => ({ token_id: r.tokenId, side: r.side.toUpperCase() })),
      },
    );
    for (const [tokenId, bySide] of Object.entries(raw)) {
      const value = bySide['BUY'] ?? bySide['SELL'];
      if (value !== undefined) out.set(tokenId, Number.parseFloat(value));
    }
  }
  return out;
}

/** 取中间价。 */
export async function getMidpoint(tokenId: string): Promise<number | undefined> {
  const result = await requestJson<{ mid: string }>(`${ENDPOINTS.clob}/midpoint`, {
    query: { token_id: tokenId },
  });
  return Number.parseFloat(result.mid);
}

/** 批量取中间价。 */
export async function getMidpoints(tokenIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < tokenIds.length; i += 500) {
    const batch = tokenIds.slice(i, i + 500);
    const raw = await requestJson<Record<string, string>>(`${ENDPOINTS.clob}/midpoints`, {
      method: 'POST',
      body: batch.map((token_id) => ({ token_id })),
    });
    for (const [tokenId, mid] of Object.entries(raw)) {
      out.set(tokenId, Number.parseFloat(mid));
    }
  }
  return out;
}

/** 取价差。 */
export async function getSpread(tokenId: string): Promise<number | undefined> {
  const result = await requestJson<{ spread: string }>(`${ENDPOINTS.clob}/spread`, {
    query: { token_id: tokenId },
  });
  return Number.parseFloat(result.spread);
}

/**
 * 取最小价格增量。
 *
 * 下单前必须知道这个值：价格不是它的整数倍会被直接拒单。
 * 注意盘口响应里也带 tick_size，但那个值可能是缓存的旧值，
 * 而这个端点反映的是当前值。真正下单时还应该监听 WS 的 tick_size_change。
 */
export async function getTickSize(tokenId: string): Promise<number | undefined> {
  const result = await requestJson<{ minimum_tick_size: number }>(
    `${ENDPOINTS.clob}/tick-size`,
    { query: { token_id: tokenId } },
  );
  return result.minimum_tick_size;
}

/** 判断是否是负风险市场。决定签名时用哪个 Exchange 合约地址。 */
export async function getNegRisk(tokenId: string): Promise<boolean> {
  const result = await requestJson<{ neg_risk: boolean }>(`${ENDPOINTS.clob}/neg-risk`, {
    query: { token_id: tokenId },
  });
  return result.neg_risk;
}

/** 价格历史的一个点。 */
export interface PricePoint {
  /** Unix 秒。 */
  timestamp: number;
  price: number;
}

/** 支持的时间区间。 */
export type PriceInterval = '1m' | '1w' | '1d' | '6h' | '1h' | 'max';

/**
 * 取价格历史。
 *
 * @param fidelity 分辨率（分钟）。文档示例用 60。
 */
export async function getPriceHistory(
  tokenId: string,
  options: { interval?: PriceInterval; fidelity?: number; startTs?: number; endTs?: number } = {},
): Promise<PricePoint[]> {
  const { interval = '1d', fidelity, startTs, endTs } = options;

  const raw = await requestJson<{ history: { t: number; p: number }[] }>(
    `${ENDPOINTS.clob}/prices-history`,
    {
      query: {
        market: tokenId,
        ...(startTs !== undefined && endTs !== undefined
          ? { start_ts: startTs, end_ts: endTs }
          : { interval }),
        ...(fidelity === undefined ? {} : { fidelity }),
      },
    },
  );

  return (raw.history ?? []).map((p) => ({ timestamp: p.t, price: p.p }));
}

/**
 * 服务端时间（Unix 秒）。
 *
 * 重要：L2 请求签名里含 timestamp，用的是**本机时间**。如果本机时钟偏移
 * 太多，服务端会认为签名过期而拒绝。启动时对一次时间能提前发现这个问题。
 */
export async function getServerTime(): Promise<number> {
  return requestJson<number>(`${ENDPOINTS.clob}/time`);
}

/** 连通性检查。 */
export async function checkHealth(): Promise<boolean> {
  try {
    await requestJson<unknown>(`${ENDPOINTS.clob}/ok`);
    return true;
  } catch {
    return false;
  }
}
