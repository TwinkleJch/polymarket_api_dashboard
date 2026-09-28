/**
 * 市场数据流 —— 服务端常驻的订单簿缓存。
 *
 * 架构位置：这是「交易所 WS」与「前端」之间的一层。前端**不应该**直连
 * Polymarket 的 WS，原因有三：
 *
 *   1. 用户流需要 CLOB 凭证，凭证绝不能被送进浏览器
 *   2. 多个标签页各自连接会浪费连接、各自维护一份订单簿，状态必然不一致
 *   3. 断线对账只能在有完整状态的一端做 —— 服务端才是那个「完整状态」
 *
 * 所以这里的职责是：一个进程内维持**一条**到交易所的 WS，缓存所有订阅
 * token 的订单簿，再把变化广播给前端。
 *
 * ⚠️ 心跳：SDK 内部全自动处理（market 流每 10s 发 PING，30s 无 PONG 判定失效）。
 * **绝对不要自己再发 PING** —— 两套心跳会互相干扰。这是实测确认过的行为。
 *
 * ⚠️ 退订限制：SDK 不支持「按单个 asset 退订」，只能整体 close 再重新订阅。
 * 所以订阅集合变化时会有一次短暂的空窗，重订阅后用 REST 快照对账。
 */

import { createPublicClient, type PublicClient } from "@polymarket/client";
import { getOrderBook, roundPrice, type OrderBook } from "./clob.js";
import { logger } from "./logger.js";

const log = logger.child("stream");

/** 盘口的一档。WS 和 REST 的字段名不同，统一成这个。 */
export interface StreamLevel {
  price: number;
  size: number;
}

/** 服务端缓存的盘口状态。 */
export interface BookState {
  tokenId: string;
  conditionId: string;
  bids: StreamLevel[];
  asks: StreamLevel[];
  bestBid: number | undefined;
  bestAsk: number | undefined;
  mid: number | undefined;
  spread: number | undefined;
  tickSize: number | undefined;
  minOrderSize: number | undefined;
  negRisk: boolean;
  lastTradePrice: number | undefined;
  /** 盘口哈希，用来判断是否真的变了。 */
  hash: string | undefined;
  /** 最后一次更新的时间戳（本地时钟）。 */
  updatedAt: number;
  /** 数据来源：快照（REST）还是增量（WS）。 */
  source: "snapshot" | "stream";
}

/** 从 WS 收到的事件。 */
export type StreamEvent =
  | { kind: "book"; tokenId: string; state: BookState }
  | {
      kind: "price_change";
      tokenId: string;
      price: number;
      size: number;
      side: string;
      bestBid: number | undefined;
      bestAsk: number | undefined;
    }
  | {
      kind: "last_trade";
      tokenId: string;
      price: number;
      side?: string;
      size?: number;
    }
  | {
      kind: "tick_size_change";
      tokenId: string;
      oldTickSize: number;
      newTickSize: number;
    }
  | { kind: "best_bid_ask"; tokenId: string; bestBid: number; bestAsk: number }
  | { kind: "market_resolved"; conditionId: string; winningOutcome?: string }
  | { kind: "connected" }
  | { kind: "disconnected"; reason: string };

export type StreamListener = (event: StreamEvent) => void;

function num(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const n =
    typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? n : undefined;
}

function levels(raw: unknown): StreamLevel[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((l) => {
      const item = l as { price?: unknown; size?: unknown };
      return { price: num(item.price) ?? 0, size: num(item.size) ?? 0 };
    })
    .filter((l) => l.size > 0)
    .sort((a, b) => a.price - b.price);
}

/** 把 WS 的 book 载荷转成 BookState。 */
function bookStateFromWs(
  payload: Record<string, unknown>,
  previous?: BookState,
): BookState {
  const tokenId = String(
    payload["assetId"] ?? payload["tokenId"] ?? previous?.tokenId ?? "",
  );

  // ⚠️ WS 的 bids 是价格升序、asks 是价格降序（跟 REST 一致）。
  // 统一排序成「买盘降序、卖盘升序」，让最优价永远在 [0]。
  const bids = levels(payload["bids"]).sort((a, b) => b.price - a.price);
  const asks = levels(payload["asks"]).sort((a, b) => a.price - b.price);

  const bestBid = bids[0]?.price;
  const bestAsk = asks[0]?.price;

  return {
    tokenId,
    conditionId: String(payload["conditionId"] ?? previous?.conditionId ?? ""),
    bids,
    asks,
    bestBid,
    bestAsk,
    mid:
      bestBid !== undefined && bestAsk !== undefined
        ? roundPrice((bestBid + bestAsk) / 2)
        : undefined,
    spread:
      bestBid !== undefined && bestAsk !== undefined
        ? roundPrice(bestAsk - bestBid)
        : undefined,
    tickSize: num(payload["tickSize"]) ?? previous?.tickSize,
    minOrderSize: num(payload["minOrderSize"]) ?? previous?.minOrderSize,
    negRisk: payload["negRisk"] === true || previous?.negRisk === true,
    lastTradePrice: num(payload["lastTradePrice"]) ?? previous?.lastTradePrice,
    hash:
      typeof payload["hash"] === "string" ? payload["hash"] : previous?.hash,
    updatedAt: Date.now(),
    source: "stream",
  };
}

/** 把 REST 快照转成 BookState。 */
function bookStateFromRest(book: OrderBook): BookState {
  // REST 返回的是 [{price,size}]，已经是数字并且上游排好序了
  const bids = book.bids.map((l) => ({ price: l.price, size: l.size }));
  const asks = book.asks.map((l) => ({ price: l.price, size: l.size }));

  return {
    tokenId: book.tokenId,
    conditionId: book.conditionId,
    bids,
    asks,
    bestBid: book.bestBid,
    bestAsk: book.bestAsk,
    mid: book.midpoint,
    spread: book.spread,
    tickSize: book.tickSize,
    minOrderSize: book.minOrderSize,
    negRisk: book.negRisk,
    lastTradePrice: book.lastTradePrice,
    hash: book.hash,
    updatedAt: Date.now(),
    source: "snapshot",
  };
}

export interface MarketStreamOptions {
  /** 订阅的 token 列表。 */
  tokenIds: readonly string[];
  /** 是否开启自定义特性事件（best_bid_ask / market_resolved）。默认开。 */
  customFeatureEnabled?: boolean;
  /** 重连退避的起始值（毫秒）。 */
  reconnectBaseMs?: number;
  /** 重连退避的上限。 */
  reconnectMaxMs?: number;
  createClient?: () => PublicClient;
  fetchBook?: typeof getOrderBook;
}

/**
 * 市场流。
 *
 * 生命周期：
 *   start()  → 建立订阅 + 拉一次 REST 快照
 *   setTokens()  → 变更订阅集合（内部会重订阅）
 *   stop()   → 关闭
 *
 * 断线处理：SDK 的 SubscriptionHandle 是 AsyncIterable，迭代结束时说明
 * 连接断了。这时按指数退避重连，**重连后立刻拉一次 REST 快照对账** ——
 * 因为 WS 不会重放断连期间的消息，只靠增量会让本地状态跟真实盘口漂移。
 */
export class MarketStream {
  #client: PublicClient | undefined;
  #handle: { close(): Promise<void> } | undefined;
  #tokens: Set<string>;
  #books = new Map<string, BookState>();
  #listeners = new Set<StreamListener>();
  #running = false;
  #connected = false;
  #reconnectAttempt = 0;
  #reconnectTimer: NodeJS.Timeout | undefined;
  #customFeatureEnabled: boolean;
  #reconnectBaseMs: number;
  #reconnectMaxMs: number;
  /** 正在重订阅时用来丢弃过期连接的事件。 */
  #generation = 0;
  #snapshotTimer: NodeJS.Timeout | undefined;
  #buffers = new Map<string, unknown[]>();
  #snapshotGenerations = new Map<string, number>();
  #snapshotTimes = new Map<string, number>();
  #createClient: () => PublicClient;
  #fetchBook: typeof getOrderBook;

  constructor(options: MarketStreamOptions) {
    this.#tokens = new Set(options.tokenIds);
    this.#createClient = options.createClient ?? createPublicClient;
    this.#fetchBook = options.fetchBook ?? getOrderBook;
    this.#customFeatureEnabled = options.customFeatureEnabled ?? true;
    this.#reconnectBaseMs = options.reconnectBaseMs ?? 1_000;
    this.#reconnectMaxMs = options.reconnectMaxMs ?? 30_000;
  }

  // ------------------------------------------------------------ 对外接口

  /** 订阅事件。返回取消订阅的函数。 */
  on(listener: StreamListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** 当前缓存的盘口。 */
  getBook(tokenId: string): BookState | undefined {
    return this.#books.get(tokenId);
  }

  /** 所有缓存的盘口。 */
  getAllBooks(): BookState[] {
    return [...this.#books.values()];
  }

  /** 当前订阅的 token。 */
  get connected(): boolean {
    return this.#connected;
  }

  get tokens(): string[] {
    return [...this.#tokens];
  }

  /**
   * 变更订阅集合。
   *
   * SDK 不支持按 asset 退订，所以集合一变就得整体重订阅。为了减少空窗，
   * 先保留旧缓存（不清空），这样前端不会看到盘口突然消失。
   */
  async setTokens(tokenIds: readonly string[]): Promise<void> {
    const next = new Set(tokenIds);
    const same =
      next.size === this.#tokens.size &&
      [...next].every((t) => this.#tokens.has(t));
    if (same) return;

    this.#tokens = next;

    // 清掉已不再订阅的缓存，但如果还在订阅就保留（避免闪烁）
    for (const key of [...this.#books.keys()]) {
      if (!next.has(key)) {
        this.#books.delete(key);
        this.#snapshotTimes.delete(key);
      }
    }

    if (this.#running) await this.#resubscribe();
  }

  /** 启动。 */
  async start(): Promise<void> {
    if (this.#running) return;
    this.#running = true;

    this.#client = this.#createClient();
    // SDK 内部重连不会结束迭代器，定期快照也负责断线后的对账。
    this.#snapshotTimer = setInterval(() => {
      void this.#refreshSnapshots();
    }, 30_000);

    await this.#subscribe();
  }

  /** 停止。 */
  async stop(): Promise<void> {
    this.#running = false;
    clearInterval(this.#snapshotTimer);
    if (this.#reconnectTimer !== undefined) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = undefined;
    }
    await this.#teardown();
  }

  // ------------------------------------------------------------ 内部实现

  #emit(event: StreamEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        // 一个监听器抛错不该影响其他监听器
        log.warn("监听器抛错:", error);
      }
    }
  }

  /** 每个 token 独立对账，慢请求不阻塞其他市场。 */
  async #refreshSnapshots(): Promise<void> {
    if (!this.#running) return;
    const generation = this.#generation;
    await Promise.all(
      [...this.#tokens].map(async (token) => {
        if (this.#snapshotGenerations.get(token) === generation) return;
        this.#snapshotGenerations.set(token, generation);
        const buffer: unknown[] = [];
        this.#buffers.set(token, buffer);
        try {
          const book = await this.#fetchBook(token).catch(() => undefined);
          if (generation !== this.#generation || !this.#tokens.has(token))
            return;
          if (book) {
            this.#books.set(token, bookStateFromRest(book));
            this.#snapshotTimes.set(token, book.timestamp?.getTime() ?? 0);
          }
          this.#buffers.delete(token);
          for (const event of buffer) this.#applyEvent(event);
          const state = this.#books.get(token);
          if (state) this.#emit({ kind: "book", tokenId: token, state });
        } finally {
          if (this.#buffers.get(token) === buffer) this.#buffers.delete(token);
          if (this.#snapshotGenerations.get(token) === generation)
            this.#snapshotGenerations.delete(token);
        }
      }),
    );
  }

  async #teardown(): Promise<void> {
    this.#generation++;
    this.#buffers.clear();
    this.#connected = false;
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = undefined;
    const handle = this.#handle;
    this.#handle = undefined;
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch (error) {
        log.debug("关闭订阅时出错（可忽略）:", error);
      }
    }
    const client = this.#client;
    if (client !== undefined) {
      try {
        await client.closeSubscriptions?.();
      } catch (error) {
        log.debug("关闭客户端订阅时出错（可忽略）:", error);
      }
    }
  }

  async #resubscribe(): Promise<void> {
    await this.#teardown();
    if (!this.#running) return;
    await this.#subscribe();
  }

  async #subscribe(): Promise<void> {
    const client = this.#client;
    if (client === undefined) return;

    const tokens = [...this.#tokens];
    if (tokens.length === 0) {
      log.debug("没有订阅任何 token，跳过");
      return;
    }

    const generation = ++this.#generation;

    try {
      const handle = await client.subscribe([
        {
          topic: "market" as const,
          assetIds: tokens,
          customFeatureEnabled: this.#customFeatureEnabled,
        },
      ]);

      // 期间又重订阅了，这个连接作废
      if (generation !== this.#generation) {
        await handle.close().catch(() => undefined);
        return;
      }

      this.#handle = handle;
      this.#reconnectAttempt = 0;
      log.info(`已订阅 ${tokens.length} 个 token 的市场流`);
      this.#connected = true;
      this.#emit({ kind: "connected" });

      // 迭代在后台跑，不阻塞调用方
      void this.#consume(handle, generation);
      await this.#refreshSnapshots();
    } catch (error) {
      log.error("建立订阅失败:", error);
      this.#scheduleReconnect();
    }
  }

  /** 消费订阅事件流。迭代结束 = 连接断了，触发重连。 */
  async #consume(
    handle: AsyncIterable<unknown>,
    generation: number,
  ): Promise<void> {
    try {
      for await (const raw of handle) {
        if (generation !== this.#generation) break;
        this.#handleEvent(raw);
      }
      // 正常结束也说明连接断了
      if (generation === this.#generation && this.#running) {
        log.warn("市场流已结束，准备重连");
        this.#connected = false;
        this.#emit({ kind: "disconnected", reason: "stream ended" });
        this.#scheduleReconnect();
      }
    } catch (error) {
      if (generation !== this.#generation) return;
      this.#connected = false;
      log.warn("市场流异常:", error);
      this.#emit({
        kind: "disconnected",
        reason: error instanceof Error ? error.message : String(error),
      });
      if (this.#running) this.#scheduleReconnect();
    }
  }

  #handleEvent(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const event = raw as { type?: string; payload?: Record<string, unknown> };
    if (!event.payload) return;
    if (
      event.type === "price_change" &&
      Array.isArray(event.payload["priceChanges"])
    ) {
      for (const change of event.payload["priceChanges"] as Record<
        string,
        unknown
      >[]) {
        this.#routeEvent(String(change["assetId"] ?? ""), {
          ...event,
          payload: { ...event.payload, priceChanges: [change] },
        });
      }
    } else if (event.payload["assetId"])
      this.#routeEvent(String(event.payload["assetId"]), raw);
    else this.#applyEvent(raw);
  }

  #routeEvent(token: string, event: unknown): void {
    if (!this.#tokens.has(token)) return;
    const buffer = this.#buffers.get(token);
    if (buffer) buffer.push(event);
    else this.#applyEvent(event);
  }

  #applyEvent(raw: unknown): void {
    if (raw === null || typeof raw !== "object") return;
    const envelope = raw as {
      type?: string;
      timestamp?: unknown;
      payload?: Record<string, unknown>;
    };
    const type = envelope.type;
    const payload = envelope.payload;
    if (type === undefined || payload === undefined) return;

    const timestamp = num(payload["timestamp"] ?? envelope.timestamp) ?? 0;
    const isOlder = (token: string) =>
      timestamp > 0 && timestamp <= (this.#snapshotTimes.get(token) ?? 0);
    if (type !== "price_change" && isOlder(String(payload["assetId"] ?? "")))
      return;

    switch (type) {
      case "book": {
        const previous = this.#books.get(String(payload["assetId"] ?? ""));
        const state = bookStateFromWs(payload, previous);
        if (state.tokenId === "") return;
        this.#books.set(state.tokenId, state);
        this.#emit({ kind: "book", tokenId: state.tokenId, state });
        return;
      }

      case "price_change": {
        const changes = payload["priceChanges"];
        if (!Array.isArray(changes)) return;
        for (const changeRaw of changes) {
          const change = changeRaw as Record<string, unknown>;
          const tokenId = String(change["assetId"] ?? "");
          if (tokenId === "" || isOlder(tokenId)) continue;

          const price = num(change["price"]);
          const size = num(change["size"]);
          const bestBid = num(change["bestBid"]);
          const bestAsk = num(change["bestAsk"]);

          // 增量更新：只更新对应价位的数量，不改整个盘口。
          // 注意 size 归零意味着该档被撤掉了，要删掉这一档。
          const existing = this.#books.get(tokenId);
          if (
            existing !== undefined &&
            price !== undefined &&
            size !== undefined
          ) {
            const side = String(change["side"] ?? "").toUpperCase();
            const book = side === "BUY" ? existing.bids : existing.asks;
            const index = book.findIndex((l) => l.price === price);
            if (size === 0) {
              if (index !== -1) book.splice(index, 1);
            } else if (index === -1) {
              book.push({ price, size });
              book.sort((a, b) =>
                side === "BUY" ? b.price - a.price : a.price - b.price,
              );
            } else {
              const level = book[index];
              if (level !== undefined) level.size = size;
            }

            existing.bestBid = existing.bids[0]?.price;
            existing.bestAsk = existing.asks[0]?.price;
            if (bestBid !== undefined) existing.bestBid = bestBid;
            if (bestAsk !== undefined) existing.bestAsk = bestAsk;
            existing.mid = undefined;
            existing.spread = undefined;
            if (
              existing.bestBid !== undefined &&
              existing.bestAsk !== undefined
            ) {
              existing.mid = roundPrice(
                (existing.bestBid + existing.bestAsk) / 2,
              );
              existing.spread = roundPrice(existing.bestAsk - existing.bestBid);
            }
            existing.updatedAt = Date.now();
            existing.source = "stream";
          }

          this.#emit({
            kind: "price_change",
            tokenId,
            price: price ?? 0,
            size: size ?? 0,
            side: String(change["side"] ?? ""),
            bestBid,
            bestAsk,
          });
        }
        return;
      }

      case "last_trade_price": {
        const tokenId = String(payload["assetId"] ?? "");
        const price = num(payload["price"]);
        if (tokenId === "" || price === undefined) return;

        const existing = this.#books.get(tokenId);
        if (existing !== undefined) {
          existing.lastTradePrice = price;
          existing.updatedAt = Date.now();
        }

        this.#emit({
          kind: "last_trade",
          tokenId,
          price,
          side:
            typeof payload["side"] === "string" ? payload["side"] : undefined,
          size: num(payload["size"]),
        });
        return;
      }

      case "tick_size_change": {
        const tokenId = String(payload["assetId"] ?? "");
        const oldTickSize = num(payload["oldTickSize"]);
        const newTickSize = num(payload["newTickSize"]);
        if (tokenId === "" || newTickSize === undefined) return;

        // ⚠️ tick size 变化会让缓存里的 tickSize 过期。下单价如果不是
        // 新 tick 的整数倍就会被拒，所以这个缓存必须实时更新。
        const existing = this.#books.get(tokenId);
        if (existing !== undefined) {
          existing.tickSize = newTickSize;
          existing.updatedAt = Date.now();
        }

        log.info(
          `tick size 变化 ${tokenId.slice(0, 12)}…: ${oldTickSize} → ${newTickSize}`,
        );
        this.#emit({
          kind: "tick_size_change",
          tokenId,
          oldTickSize: oldTickSize ?? 0,
          newTickSize,
        });
        return;
      }

      case "best_bid_ask": {
        const tokenId = String(payload["assetId"] ?? "");
        const bestBid = num(payload["bestBid"]);
        const bestAsk = num(payload["bestAsk"]);
        if (tokenId === "" || bestBid === undefined || bestAsk === undefined)
          return;

        const existing = this.#books.get(tokenId);
        if (existing !== undefined) {
          existing.bestBid = bestBid;
          existing.bestAsk = bestAsk;
          existing.mid = roundPrice((bestBid + bestAsk) / 2);
          existing.spread = roundPrice(bestAsk - bestBid);
          existing.updatedAt = Date.now();
        }

        this.#emit({ kind: "best_bid_ask", tokenId, bestBid, bestAsk });
        return;
      }

      case "market_resolved": {
        const conditionId = String(payload["conditionId"] ?? "");
        if (conditionId === "") return;
        log.info(`市场已结算 ${conditionId}`);
        this.#emit({
          kind: "market_resolved",
          conditionId,
          winningOutcome:
            typeof payload["winningOutcome"] === "string"
              ? payload["winningOutcome"]
              : undefined,
        });
        return;
      }

      default:
        // 新的事件类型直接忽略，不报错 —— 服务端加新类型不该让我们崩
        log.debug(`未处理的事件类型: ${type}`);
    }
  }

  /** 指数退避 + 抖动地安排重连。 */
  #scheduleReconnect(): void {
    if (!this.#running || this.#reconnectTimer !== undefined) return;

    const attempt = this.#reconnectAttempt++;
    const delay = Math.min(
      this.#reconnectMaxMs,
      this.#reconnectBaseMs * 2 ** attempt,
    );
    const jitter = Math.random() * delay * 0.3;
    const wait = Math.round(delay * 0.7 + jitter);

    log.info(`${Math.round(wait / 1000)}s 后重连（第 ${attempt + 1} 次）`);

    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = undefined;
      void this.#reconnect();
    }, wait);
  }

  async #reconnect(): Promise<void> {
    if (!this.#running) return;

    try {
      // 先停止旧连接，再订阅和补快照；快照不得覆盖更新的实时数据。
      await this.#teardown();
      await this.#subscribe();
    } catch (error) {
      log.error("重连失败:", error);
      this.#scheduleReconnect();
    }
  }
}
