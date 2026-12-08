export interface EventItem {
  id: string;
  slug: string;
  title: string;
  icon?: string;
  image?: string;
  description?: string;
  /** 累计成交量。 */
  volume?: number;
  volume24hr?: number;
  /** 近一周成交量。 */
  volume1wk?: number;
  liquidity?: number;
  endDate?: string;
  markets?: Market[];
  /** 同一事件系列的其他到期日，官网用这组子标签切换。 */
  series?: { id?: string; slug?: string; title?: string }[];
  seriesSlug?: string;
}

/** 系列里的一个到期日。价格是第一个结果（通常是「是」）的现价。 */
export interface SeriesEvent {
  id: string;
  slug: string;
  title: string;
  endDate?: string | null;
  closed?: boolean;
  price?: number | null;
}

export interface Market {
  id: string;
  slug?: string;
  question?: string;
  groupItemTitle?: string;
  description?: string;
  conditionId?: string;
  outcomes?: string | string[];
  outcomePrices?: string | string[];
  clobTokenIds?: string | string[];
  closed?: boolean;
  archived?: boolean;
  active?: boolean;
  acceptingOrders?: boolean;
  endDate?: string;
  volume24hr?: number;
  resolutionSource?: string;
  feeSchedule?: { rate?: number; takerOnly?: boolean };
  events?: { slug?: string }[];
}

export interface Category {
  slug: string;
  label: string;
}

export interface BookLevel {
  price: number;
  size: number;
}

export interface Book {
  bids: BookLevel[];
  asks: BookLevel[];
  bestBid?: number | null;
  bestAsk?: number | null;
  spread?: number | null;
  mid?: number | null;
  lastTradePrice?: number | null;
  minOrderSize?: number;
  tickSize?: number;
  negRisk?: boolean;
  source?: "stream" | "snapshot";
  updatedAt?: number;
}

export interface PricePoint {
  price: number;
  timestamp: number;
}

export interface Position {
  tokenId: string;
  conditionId: string;
  eventSlug?: string;
  title: string;
  outcome: string;
  size: number;
  avgPrice: number;
  currentPrice: number;
  currentValue: number;
  totalCost: number;
  initialValue: number;
  unrealizedPnl: number;
  totalPnl: number;
  entryFees: number;
  status?: string;
}

export interface Order {
  id: string;
  conditionId: string;
  tokenId: string;
  side: "BUY" | "SELL";
  price: number;
  originalSize: number;
  sizeMatched: number;
  outcome: string;
  orderType: string;
  status?: string;
  title?: string;
  eventSlug?: string;
  createdAt?: string | number;
  expiresAt?: string | number;
}

export interface Activity {
  timestamp: number;
  type: string;
  title?: string;
  outcome?: string;
  size?: number;
  price?: number;
  usdcSize?: number;
  conditionId?: string;
}

export interface Trade {
  timestamp: number;
  title: string;
  outcome: string;
  side: "BUY" | "SELL";
  price: number;
  size: number;
  eventSlug?: string;
}

export interface Page<T> {
  data: T[];
  hasMore?: boolean;
  nextCursor?: string | null;
  notice?: string;
  pagination?: { hasMore?: boolean; has_more?: boolean };
}

export interface Readiness {
  balance: number;
  availableBalance: number;
  collateralApproved: boolean;
  openOrders: number;
  regionBlocked: boolean;
  closedOnly: boolean;
  canBuy?: boolean;
}

export interface TradingStatus {
  configured: boolean;
  enabled: boolean;
  connected: boolean;
  account?: { signer?: string } | null;
  readiness?: Readiness | null;
  unresolved?: { id: string; at: number }[];
  error?: string | null;
}

export interface Draft {
  tokenId: string;
  conditionId: string;
  side: "BUY" | "SELL";
  kind: "limit" | "market";
  price: number;
  quantity: number;
  timeInForce: "FAK" | "FOK" | "GTC" | "GTD";
  postOnly: boolean;
  expiration?: number;
}

export interface Preview {
  id: string;
  draft: Draft;
  wallet: string;
  title: string;
  outcome: string;
  expiresAt: number;
  estimate: {
    shares: number;
    notional: number;
    averagePrice: number | null;
    remaining: number;
  };
  balance: number;
  availableShares: number;
}

export interface OrderResult {
  ok: boolean;
  orderId?: string;
  status?: string;
  makingAmount?: number;
  takingAmount?: number;
  code?: string;
  message?: string;
}

export interface Comment {
  author?: string;
  body: string;
  translation?: string;
  createdAt?: string | number;
  reactions?: number;
  replies?: Comment[];
}

export interface DepositAsset {
  chainId: string;
  chainName?: string;
  minCheckoutUsd: number;
  token: { address: string; symbol: string; decimals: number };
}

export interface BridgeTransaction {
  status: string;
  fromChainId: string;
  fromAmountBaseUnit?: string;
  fromTokenAddress: string;
  createdTimeMs?: number;
}

export interface Transfer {
  timestamp: number;
  type: string;
  usdcSize: number;
}
