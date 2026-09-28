import type { OrderBook } from "../core/clob.js";

export interface OrderDraft {
  tokenId: string;
  conditionId: string;
  side: "BUY" | "SELL";
  kind: "limit" | "market";
  price: number;
  quantity: number;
  timeInForce: "GTC" | "GTD" | "FAK" | "FOK";
  expiration?: number;
  postOnly: boolean;
}

export class TradingError extends Error {
  constructor(
    message: string,
    readonly code = "invalid_order",
    readonly status = 400,
  ) {
    super(message);
  }
}

function decimal(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^(?:\d+\.?\d*|\.\d+)$/.test(value))
    return Number(value);
  return NaN;
}

export function parseDraft(value: unknown): OrderDraft {
  if (!value || typeof value !== "object")
    throw new TradingError("订单参数不能为空");
  const v = value as Record<string, unknown>;
  if (typeof v["tokenId"] !== "string" || !/^\d{1,78}$/.test(v["tokenId"]))
    throw new TradingError("结果 token 无效");
  if (
    typeof v["conditionId"] !== "string" ||
    !/^0x[0-9a-fA-F]{64}$/.test(v["conditionId"])
  )
    throw new TradingError("市场标识无效");
  if (v["side"] !== "BUY" && v["side"] !== "SELL")
    throw new TradingError("请选择买入或卖出");
  if (v["kind"] !== "limit" && v["kind"] !== "market")
    throw new TradingError("订单类型无效");
  const price = decimal(v["price"]);
  const quantity = decimal(v["quantity"]);
  if (!Number.isFinite(price) || price <= 0 || price >= 1)
    throw new TradingError("价格必须大于 0 且小于 1");
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000)
    throw new TradingError("金额或股数必须在 0 到 1,000,000 之间");
  if (Math.abs(quantity * 1e6 - Math.round(quantity * 1e6)) > 1e-5)
    throw new TradingError("金额或股数最多支持 6 位小数");
  if (
    !(v["kind"] === "market" && v["side"] === "BUY") &&
    Math.abs(quantity * 100 - Math.round(quantity * 100)) > 1e-7
  )
    throw new TradingError("股数最多支持 2 位小数，避免 SDK 自动截断数量");
  const tif = v["timeInForce"];
  if (
    v["kind"] === "limit"
      ? !["GTC", "GTD"].includes(String(tif))
      : !["FAK", "FOK"].includes(String(tif))
  )
    throw new TradingError("订单有效期与类型不匹配");
  if (v["postOnly"] !== undefined && typeof v["postOnly"] !== "boolean")
    throw new TradingError("只挂单参数无效");
  if (v["kind"] === "market" && v["postOnly"])
    throw new TradingError("市价单不能选择只挂单");
  const expiration = tif === "GTD" ? decimal(v["expiration"]) : undefined;
  if (
    expiration !== undefined &&
    (!Number.isInteger(expiration) || expiration < Date.now() / 1000 + 180)
  )
    throw new TradingError("到期时间至少需要在 3 分钟之后");
  return {
    tokenId: v["tokenId"],
    conditionId: v["conditionId"],
    side: v["side"],
    kind: v["kind"],
    price,
    quantity,
    timeInForce: tif as OrderDraft["timeInForce"],
    expiration,
    postOnly: v["postOnly"] === true,
  };
}

/** 根据交易所最新约束校验，浏览器传来的 tick 和余额不可信。 */
export function validateAgainstBook(draft: OrderDraft, book: OrderBook): void {
  if (!book.tickSize || !book.minOrderSize)
    throw new TradingError("交易所未返回完整的下单约束，请刷新后重试");
  const ratio = draft.price / book.tickSize;
  if (Math.abs(ratio - Math.round(ratio)) > 1e-7)
    throw new TradingError("价格必须符合最小变动单位 " + book.tickSize);
  if (draft.price < book.tickSize || draft.price > 1 - book.tickSize)
    throw new TradingError("价格超出市场允许的范围");
  if (
    !(draft.kind === "market" && draft.side === "BUY") &&
    draft.quantity < book.minOrderSize
  )
    throw new TradingError("最小下单数量为 " + book.minOrderSize + " 股");
  if (draft.kind === "market" && draft.side === "BUY" && draft.quantity < 1)
    throw new TradingError("市价买入金额至少为 1 pUSD");
  if (
    draft.postOnly &&
    ((draft.side === "BUY" &&
      book.bestAsk !== undefined &&
      draft.price >= book.bestAsk) ||
      (draft.side === "SELL" &&
        book.bestBid !== undefined &&
        draft.price <= book.bestBid))
  )
    throw new TradingError("当前价格会立即成交，不能使用只挂单");
  if (
    draft.expiration !== undefined &&
    draft.expiration < Date.now() / 1000 + 180
  )
    throw new TradingError("订单到期时间太近，请重新设置");
}

export function estimateFill(draft: OrderDraft, book: OrderBook) {
  const budget = draft.kind === "market" && draft.side === "BUY";
  let remaining = draft.quantity,
    shares = 0,
    notional = 0;
  const levels = draft.side === "BUY" ? book.asks : book.bids;
  for (const level of levels) {
    if (
      draft.side === "BUY"
        ? level.price > draft.price
        : level.price < draft.price
    )
      break;
    const take = Math.min(
      level.size,
      budget ? remaining / level.price : remaining,
    );
    shares += take;
    notional += take * level.price;
    remaining -= budget ? take * level.price : take;
    if (remaining < 1e-8) break;
  }
  return {
    shares,
    notional,
    averagePrice: shares > 0 ? notional / shares : null,
    remaining: Math.max(0, remaining),
  };
}
