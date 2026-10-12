/**
 * Data API —— 持仓、活动、成交、账户价值。全部公开可查（给个地址就行）。
 *
 * ⚠️ v1 与 v2 并存，且**行为完全不同**：
 *
 *   v1: 裸数组，camelCase        → [{proxyWallet, conditionId, ...}]
 *   v2: {data, pagination} 封装，snake_case → {data:[{proxy_wallet, condition_id, ...}], pagination:{...}}
 *
 * v2 是新的默认（游标分页 + 统一响应封装），限流也更宽松（800 vs 1000/10s，
 * 但端点级限制不同）。这里对外统一用 camelCase，把 v2 的 snake_case 转换掉，
 * 免得调用方要同时记住两套命名。
 *
 * 重要区分：这里的「公开可查」——用别人的地址能查到他的持仓和成交，
 * 这些数据在链上和 Polymarket 页面上本来就是公开的。所以只读账户数据
 * **不需要任何认证**，这跟「查自己的挂单」是两回事（后者要认证，见 orders 部分）。
 */

import { ENDPOINTS } from './config.js';
import { requestJson } from './http.js';
import { logger } from './logger.js';

const log = logger.child('data');

/** 统一分页响应。 */
export interface Page<T> {
  data: T[];
  /** 还有更多数据时用于取下一页。 */
  nextCursor?: string;
  hasMore: boolean;
  limit: number;
  offset: number;
}

interface RawPage {
  data?: unknown[];
  pagination?: {
    limit?: number;
    offset?: number;
    has_more?: boolean;
    next_cursor?: string;
  };
}

/** 一个持仓。 */
export interface Position {
  /** 持仓归属的 Deposit Wallet 地址。 */
  wallet: string;
  /** 这个持仓的市场。 */
  conditionId: string;
  /** 持有的那个 outcome 的 token ID。 */
  tokenId: string;
  title: string;
  slug: string;
  eventSlug?: string | undefined;
  eventId?: string | undefined;
  /** 持有的结果名，如 "Yes" / "No" / 队名。 */
  outcome: string;
  outcomeIndex: number;
  /** 反向结果的 token ID —— 做「平仓」时需要它。 */
  oppositeTokenId?: string | undefined;
  oppositeOutcome?: string | undefined;
  /** 持有份额。 */
  size: number;
  avgPrice: number;
  /** 当前价格。 */
  currentPrice: number;
  /** 当前市值 = size × currentPrice。 */
  currentValue: number;
  /** 建仓成本（不含费）。 */
  initialValue: number;
  /** 含费的总成本。 */
  totalCost: number;
  /** 建仓时付的费用。 */
  entryFees: number;
  /** 已实现盈亏。 */
  realizedPnl: number;
  /** 未实现盈亏。 */
  unrealizedPnl: number;
  totalPnl: number;
  percentPnl: number;
  /** 市场是否已可赎回（结算了）。 */
  redeemable: boolean;
  /** 是否可以与反向持仓合并（省 gas 的平仓方式）。 */
  mergeable: boolean;
  negRisk: boolean;
  archived: boolean;
  status?: string | undefined;
  endDate?: string | undefined;
  icon?: string | undefined;
}

/** 一条账户活动记录。 */
export type ActivityType =
  | 'TRADE'
  | 'SPLIT'
  | 'MERGE'
  | 'REDEEM'
  | 'REWARD'
  | 'CONVERSION'
  | 'YIELD'
  | 'DEPOSIT'
  | 'WITHDRAWAL';

export interface Activity {
  wallet: string;
  timestamp: number;
  type: ActivityType | string;
  conditionId?: string | undefined;
  tokenId?: string | undefined;
  title?: string | undefined;
  slug?: string | undefined;
  outcome?: string | undefined;
  outcomeIndex?: number | undefined;
  side?: 'BUY' | 'SELL' | undefined;
  size: number;
  usdcSize: number;
  price: number;
  transactionHash?: string | undefined;
}

/** 一笔成交。 */
export interface Trade {
  wallet: string;
  conditionId?: string | undefined;
  tokenId?: string | undefined;
  title?: string | undefined;
  slug?: string | undefined;
  eventSlug?: string | undefined;
  outcome?: string | undefined;
  outcomeIndex?: number | undefined;
  side: 'BUY' | 'SELL';
  size: number;
  price: number;
  timestamp: number;
  transactionHash?: string | undefined;
  /** 成交对手方的显示名（可能为空）。 */
  name?: string | undefined;
  pseudonym?: string | undefined;
}

// ---------------------------------------------------------------- 归一化
// v2 用 snake_case，v1 用 camelCase。下面这些 helper 两边都认，
// 这样即使某个端点悄悄从 v2 退回 v1，代码也不会静默拿到 undefined。

function pick<T>(obj: Record<string, unknown>, ...keys: string[]): T | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null) return value as T;
  }
  return undefined;
}

function num(obj: Record<string, unknown>, ...keys: string[]): number {
  const v = pick<number | string>(obj, ...keys);
  if (v === undefined) return 0;
  const n = typeof v === 'number' ? v : Number.parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

function optNum(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  const v = pick<number | string>(obj, ...keys);
  if (v === undefined) return undefined;
  const n = typeof v === 'number' ? v : Number.parseFloat(v);
  return Number.isFinite(n) ? n : undefined;
}

function str(obj: Record<string, unknown>, ...keys: string[]): string {
  return pick<string>(obj, ...keys) ?? '';
}

function optStr(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  const v = pick<string>(obj, ...keys);
  return v === undefined || v === '' ? undefined : v;
}

function bool(obj: Record<string, unknown>, ...keys: string[]): boolean {
  return pick<boolean>(obj, ...keys) === true;
}

function normalizePosition(raw: Record<string, unknown>): Position {
  return {
    wallet: str(raw, 'proxy_wallet', 'proxyWallet', 'user'),
    conditionId: str(raw, 'condition_id', 'conditionId'),
    tokenId: str(raw, 'token_id', 'tokenId', 'asset'),
    title: str(raw, 'title'),
    slug: str(raw, 'slug'),
    eventSlug: optStr(raw, 'event_slug', 'eventSlug'),
    eventId: optStr(raw, 'event_id', 'eventId'),
    outcome: str(raw, 'outcome'),
    outcomeIndex: num(raw, 'outcome_index', 'outcomeIndex'),
    oppositeTokenId: optStr(raw, 'opposite_token_id', 'oppositeAsset'),
    oppositeOutcome: optStr(raw, 'opposite_outcome', 'oppositeOutcome'),
    size: num(raw, 'current_size', 'size'),
    avgPrice: num(raw, 'avg_price', 'avgPrice'),
    currentPrice: num(raw, 'current_price', 'curPrice'),
    currentValue: num(raw, 'current_value', 'currentValue'),
    initialValue: num(raw, 'entry_cost_usdc', 'initialValue'),
    totalCost: num(raw, 'total_cost_usdc', 'totalCost'),
    entryFees: num(raw, 'entry_fees_usdc', 'entryFeesUsdc'),
    realizedPnl: num(raw, 'realized_pnl', 'realizedPnl'),
    unrealizedPnl: num(raw, 'unrealized_pnl', 'cashPnl'),
    totalPnl: num(raw, 'total_pnl', 'cashPnl'),
    percentPnl: num(raw, 'percent_pnl', 'percentPnl'),
    redeemable: bool(raw, 'redeemable'),
    mergeable: bool(raw, 'mergeable'),
    negRisk: bool(raw, 'negative_risk', 'negativeRisk', 'negRisk'),
    archived: bool(raw, 'archived'),
    status: optStr(raw, 'status'),
    endDate: optStr(raw, 'end_date', 'endDate'),
    icon: optStr(raw, 'icon'),
  };
}

function normalizeActivity(raw: Record<string, unknown>): Activity {
  return {
    wallet: str(raw, 'proxy_wallet', 'proxyWallet', 'user'),
    timestamp: num(raw, 'timestamp'),
    type: str(raw, 'type'),
    conditionId: optStr(raw, 'condition_id', 'conditionId'),
    tokenId: optStr(raw, 'token_id', 'tokenId', 'asset'),
    title: optStr(raw, 'title'),
    slug: optStr(raw, 'slug'),
    outcome: optStr(raw, 'outcome'),
    outcomeIndex: optNum(raw, 'outcome_index', 'outcomeIndex'),
    side: optStr(raw, 'side') as 'BUY' | 'SELL' | undefined,
    size: num(raw, 'size'),
    usdcSize: num(raw, 'usdc_size', 'usdcSize'),
    price: num(raw, 'price'),
    transactionHash: optStr(raw, 'transaction_hash', 'transactionHash'),
  };
}

function normalizeTrade(raw: Record<string, unknown>): Trade {
  return {
    wallet: str(raw, 'proxy_wallet', 'proxyWallet'),
    conditionId: optStr(raw, 'condition_id', 'conditionId'),
    tokenId: optStr(raw, 'token_id', 'tokenId', 'asset'),
    title: optStr(raw, 'title'),
    slug: optStr(raw, 'slug'),
    eventSlug: optStr(raw, 'event_slug', 'eventSlug'),
    outcome: optStr(raw, 'outcome'),
    outcomeIndex: optNum(raw, 'outcome_index', 'outcomeIndex'),
    side: (optStr(raw, 'side') ?? 'BUY') as 'BUY' | 'SELL',
    size: num(raw, 'size'),
    price: num(raw, 'price'),
    timestamp: num(raw, 'timestamp'),
    transactionHash: optStr(raw, 'transaction_hash', 'transactionHash'),
    name: optStr(raw, 'name'),
    pseudonym: optStr(raw, 'pseudonym'),
  };
}

/**
 * 打一个可能返回 v1（裸数组）或 v2（封装对象）的端点，统一成 Page。
 *
 * 这是本模块的核心容错：不确定端点返回哪套格式时，两种都认。
 */
async function fetchPage(
  path: string,
  query: Record<string, string | number | boolean | undefined>,
  normalize: (raw: Record<string, unknown>) => unknown,
): Promise<Page<never>> {
  const raw = await requestJson<unknown>(`${ENDPOINTS.data}${path}`, { query });

  let rows: Record<string, unknown>[];
  let pagination: RawPage['pagination'];

  if (Array.isArray(raw)) {
    // v1 形态：裸数组
    rows = raw as Record<string, unknown>[];
    pagination = undefined;
  } else if (raw !== null && typeof raw === 'object') {
    // v2 形态：{ data, pagination }
    const envelope = raw as RawPage;
    rows = (envelope.data ?? []) as Record<string, unknown>[];
    pagination = envelope.pagination;
  } else {
    log.warn(`${path} 返回了非预期结构，当作空结果处理`);
    rows = [];
    pagination = undefined;
  }

  return {
    data: rows.map(normalize) as never[],
    nextCursor: pagination?.next_cursor,
    hasMore: pagination?.has_more ?? false,
    limit: pagination?.limit ?? rows.length,
    offset: pagination?.offset ?? 0,
  } as Page<never>;
}

/** 持仓状态。 */
export type PositionStatus = 'OPEN' | 'REDEEMABLE' | 'CLOSED';

/** 查询持仓。 */
export async function listPositions(options: {
  user: string;
  /** 按市场 conditionId 过滤。 */
  market?: string | readonly string[];
  limit?: number;
  /** v2 是游标分页，offset 会报 400 —— 用 cursor。 */
  cursor?: string;
  /** 仅 v1 可用。v2 传 offset 会直接 400。 */
  offset?: number;
  /**
   * 持仓状态过滤。
   *
   * ⚠️ 实测行为（2026-09-24）：
   *   - 不传 status  → 返回 OPEN + REDEEMABLE **合并**的结果
   *   - status=OPEN  → 同样返回合并结果（4 个 OPEN + 53 个 REDEEMABLE）
   *   - status=REDEEMABLE → 只返回已结算未赎回的
   *   - status=CLOSED → 已归档的历史持仓
   *
   * 也就是说 `OPEN` **不代表「只剩真正持仓」** —— 它包含了已结算未赎回的。
   * 要拿「当前真正持有的仓位」，必须自己在本地按 status 过滤掉 REDEEMABLE。
   * 这个反直觉的行为导致持仓列表混入 53 条噪音，所以 fetchAllPositions
   * 默认会做这个过滤。
   */
  status?: PositionStatus;
  /** 用 v2 端点（默认）还是 v1。 */
  version?: 1 | 2;
}): Promise<Page<Position>> {
  const { user, market, limit = 100, cursor, offset = 0, status, version = 2 } = options;

  const markets = market === undefined ? [] : Array.isArray(market) ? market : [market];

  const query: Record<string, string | number | boolean | undefined> = {
    user,
    limit,
    ...(markets.length === 0 ? {} : { market: markets.join(',') }),
    ...(status === undefined ? {} : { status }),
    // ⚠️ v2 只认 cursor。传 offset 会返回 400
    // "pages are cursor-only, pass 'cursor' from a prior response's next_cursor"
    ...(version === 2
      ? cursor === undefined
        ? {}
        : { cursor }
      : offset === 0
        ? {}
        : { offset }),
  };

  const page = await fetchPage(
    version === 2 ? '/v2/positions' : '/positions',
    query,
    normalizePosition,
  );
  return page as unknown as Page<Position>;
}

/**
 * 拉取持仓（自动游标翻页）。
 *
 * 默认**只返回真正持有的仓位**——即剔除已结算未赎回（REDEEMABLE）的那些。
 * 因为 API 的 status=OPEN 并不做这件事（见 listPositions 的注释），
 * 不剔除的话列表会被几十条历史噪音淹没。
 *
 * 传 `includeRedeemable: true` 可以看到全部，或传 statuses 精确指定要哪些状态。
 */
export async function fetchAllPositions(options: {
  user: string;
  pageSize?: number;
  maxPages?: number;
  version?: 1 | 2;
  /** 是否包含已结算未赎回的持仓。默认 false。 */
  includeRedeemable?: boolean;
  /** 精确指定要的状态。给了这个就忽略 includeRedeemable。 */
  statuses?: readonly PositionStatus[];
}): Promise<Position[]> {
  const {
    user,
    pageSize = 100,
    maxPages = 50,
    version = 2,
    includeRedeemable = false,
    statuses,
  } = options;

  // 决定保留哪些状态。注意不能用 status=OPEN 让服务端过滤 —— 服务端会
  // 把它和 REDEEMABLE 一起返回，所以过滤必须在这里做。
  const keep: Set<string> | undefined =
    statuses !== undefined
      ? new Set<string>(statuses)
      : includeRedeemable
        ? undefined
        : new Set(['OPEN']);

  const all: Position[] = [];
  let cursor: string | undefined;
  let offset = 0;

  for (let page = 0; page < maxPages; page++) {
    const result = await listPositions({
      user,
      limit: pageSize,
      version,
      ...(version === 1 ? { offset } : cursor === undefined ? {} : { cursor }),
    });

    for (const position of result.data) {
      if (keep === undefined || keep.has(position.status ?? 'OPEN')) {
        all.push(position);
      }
    }

    if (!result.hasMore) break;
    if (version === 1) {
      offset += pageSize;
    } else {
      if (result.nextCursor === undefined) break;
      cursor = result.nextCursor;
    }
  }

  return all;
}

/**
 * 只取已结算但还没赎回的持仓。
 *
 * 这些是「市场已结束、结果已定，但链上还没赎回」的仓位。注意
 * **REDEEMABLE 不代表你赢了** —— 输的那一侧也是 REDEEMABLE，
 * 只是价值为 0。所以 UI 上要按现价区分「有钱可领」和「只是没清理」。
 */
export async function listRedeemablePositions(user: string): Promise<Position[]> {
  return fetchAllPositions({ user, statuses: ['REDEEMABLE'] });
}

/**
 * 从可赎回持仓里筛出「真正还有价值」的。
 *
 * 判据：现价 > 0（赢的那一侧结算后现价为 1，输的为 0）。
 * 用 0.5 作阈值容错，因为有些市场结算后价格不会精确落到 0 或 1。
 */
export function valuableRedeemable(positions: readonly Position[], threshold = 0.5): Position[] {
  return positions.filter((p) => (p.currentPrice ?? 0) > threshold);
}

/** 查询账户活动（成交、赎回、拆分等）。 */
export async function listActivity(options: {
  user: string;
  limit?: number;
  cursor?: string;
  /** 仅 v1 可用。 */
  offset?: number;
  type?: ActivityType | readonly ActivityType[];
  sortBy?: 'TIMESTAMP' | 'TOKENS' | 'CASH';
  sortDirection?: 'ASC' | 'DESC';
  version?: 1 | 2;
}): Promise<Page<Activity>> {
  const {
    user,
    limit = 100,
    cursor,
    offset = 0,
    type,
    sortBy = 'TIMESTAMP',
    sortDirection = 'DESC',
    version = 2,
  } = options;

  const types = type === undefined ? [] : Array.isArray(type) ? type : [type];
  // 官网的充值和提现在活动里，但两个版本默认都排除。
  // 只有明确要这两类时才打开，避免普通活动列表混进转账。
  const includeTransfers = types.some((item) => item === 'DEPOSIT' || item === 'WITHDRAWAL');

  const page = await fetchPage(
    version === 2 ? '/v2/activity' : '/activity',
    {
      user,
      limit,
      ...(version === 2
        ? cursor === undefined
          ? {}
          : { cursor }
        : offset === 0
          ? {}
          : { offset }),
      sortBy,
      sortDirection,
      ...(types.length === 0 ? {} : { type: types.join(',') }),
      ...(includeTransfers
        ? { [version === 2 ? 'exclude_deposits_withdrawals' : 'excludeDepositsWithdrawals']: false }
        : {}),
    },
    normalizeActivity,
  );
  return page as unknown as Page<Activity>;
}

/** 查询成交记录。不传 user 时返回全市场成交流水。 */
export async function listTrades(options: {
  user?: string;
  /** 按市场 conditionId 过滤。 */
  market?: string | readonly string[];
  limit?: number;
  cursor?: string;
  /** 仅 v1 可用。 */
  offset?: number;
  /** 只返回某个时间之后的成交（Unix 秒）。 */
  after?: number;
  /** 按成交额下限过滤，用来找大额成交。 */
  filterAmount?: number;
  version?: 1 | 2;
} = {}): Promise<Page<Trade>> {
  const {
    user,
    market,
    limit = 100,
    cursor,
    offset = 0,
    after,
    filterAmount,
    version = 2,
  } = options;

  const markets = market === undefined ? [] : Array.isArray(market) ? market : [market];

  const page = await fetchPage(
    version === 2 ? '/v2/trades' : '/trades',
    {
      limit,
      ...(version === 2
        ? cursor === undefined
          ? {}
          : { cursor }
        : offset === 0
          ? {}
          : { offset }),
      ...(user === undefined ? {} : { user }),
      ...(markets.length === 0 ? {} : { market: markets.join(',') }),
      ...(after === undefined ? {} : { after }),
      ...(filterAmount === undefined ? {} : { filterAmount }),
    },
    normalizeTrade,
  );
  return page as unknown as Page<Trade>;
}

/**
 * 查询账户总值（USDC 余额 + 持仓市值）。
 *
 * v1 端点，返回裸数组，但只有一个元素。
 */
export async function getPortfolioValue(
  user: string,
): Promise<{ value: number } | undefined> {
  const raw = await requestJson<{ user: string; value: number }[]>(
    `${ENDPOINTS.data}/value`,
    { query: { user } },
  );
  const first = raw[0];
  return first === undefined ? undefined : { value: first.value };
}

/**
 * 汇总一个账户的盈亏。
 *
 * 把持仓的已实现/未实现盈亏加总。注意这跟官网的「总盈亏」口径可能
 * 略有差异（官网可能包含已结算且已赎回的历史市场），所以只作为参考。
 */
export function summarizePnl(positions: readonly Position[]): {
  positions: number;
  currentValue: number;
  totalCost: number;
  unrealizedPnl: number;
  realizedPnl: number;
  totalPnl: number;
} {
  let currentValue = 0;
  let totalCost = 0;
  let unrealizedPnl = 0;
  let realizedPnl = 0;

  for (const p of positions) {
    currentValue += p.currentValue;
    totalCost += p.totalCost;
    unrealizedPnl += p.unrealizedPnl;
    realizedPnl += p.realizedPnl;
  }

  return {
    positions: positions.length,
    currentValue,
    totalCost,
    unrealizedPnl,
    realizedPnl,
    totalPnl: unrealizedPnl + realizedPnl,
  };
}
