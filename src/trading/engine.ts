import { randomUUID } from "node:crypto";
import {
  createSecureClient,
  OrderSide,
  OrderType,
  type SecureClient,
} from "@polymarket/client";
import { builderApiKey } from "@polymarket/client/node";
import { AssetType } from "@polymarket/bindings/clob";
import { keySigner } from "./signer.js";
import { updateBalanceAllowance } from "@polymarket/client/actions";
import { loadTradingConfig, requireWalletAddress } from "../core/config.js";
import { getOrderBook } from "../core/clob.js";
import { getMarketByConditionId, parseJsonArray } from "../core/gamma.js";
import { checkGeo, classifyGeo } from "../core/geoblock.js";
import { redactString } from "../core/redact.js";
import { OrderJournal } from "./journal.js";
import {
  parseDraft,
  validateAgainstBook,
  estimateFill,
  TradingError,
  type OrderDraft,
} from "./domain.js";

interface Preview {
  wallet: string;
  id: string;
  draft: OrderDraft;
  title: string;
  outcome: string;
  expiresAt: number;
  estimate: ReturnType<typeof estimateFill>;
  maxNotional: number;
  balance: number;
  availableShares: number;
}

const defaults = {
  createClient: createSecureClient,
  getMarket: getMarketByConditionId,
  getBook: getOrderBook,
  geo: checkGeo,
  allowance: updateBalanceAllowance,
  now: Date.now,
  watch: true,
  reloadConfig: () => {},
};
export type TradingDependencies = typeof defaults;

export class TradingEngine {
  private client?: SecureClient;
  private connecting?: Promise<SecureClient>;
  private previews = new Map<string, Preview>();
  private closedOnly = false;
  private readiness?: {
    checkedAt: number;
    regionBlocked: boolean;
    closedOnly: boolean;
    balance: number;
    availableBalance: number;
    openOrders: number;
    collateralApproved: boolean;
    canBuy: boolean;
  };
  private streamConnected = false;
  private stopped = false;
  private reconnect?: NodeJS.Timeout;
  private serial: Promise<unknown> = Promise.resolve();
  private readonly deps: TradingDependencies;
  constructor(
    private readonly journal: OrderJournal,
    private readonly changed: () => void = () => {},
    deps: Partial<TradingDependencies> = {},
  ) {
    this.deps = { ...defaults, ...deps };
  }

  status() {
    if (!this.client && !this.connecting) this.deps.reloadConfig();
    const missing = [
      "POLYMARKET_WALLET_ADDRESS",
      "POLYMARKET_SIGNER_PRIVATE_KEY",
    ].filter((k) => !process.env[k]?.trim());
    const enabled = /^(1|true)$/i.test(
      process.env["POLYMARKET_ENABLE_TRADING"] ?? "",
    );
    return {
      enabled,
      readiness: this.readiness,
      configured: missing.length === 0,
      connected: Boolean(this.client),
      missing,
      account: this.client?.account,
      closedOnly: this.closedOnly,
      streamConnected: this.streamConnected,
      unresolved: this.journal.unresolved(),
    };
  }

  private async connect(): Promise<SecureClient> {
    if (this.client) return this.client;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      this.deps.reloadConfig();
      const config = loadTradingConfig();
      if (!config.tradingEnabled)
        throw new TradingError(
          "实盘交易尚未启用，请先完成账户授权与本地配置",
          "trading_disabled",
          409,
        );
      const signer = keySigner(config.signerPrivateKey);
      // 交易进程只签单，禁止 SDK 自动提交钱包授权或资金操作。
      const client = await this.deps.createClient({
        wallet: requireWalletAddress(config),
        signer,
        // Builder 凭证负责 CLOB/Relayer 的应用级鉴权，不能替代账户签名。
        apiKey: config.builder
          ? builderApiKey({
              key: config.builder.apiKey,
              secret: config.builder.secret,
              passphrase: config.builder.passphrase,
            })
          : undefined,
      });
      this.closedOnly = await client.fetchClosedOnlyMode();
      this.client = client;
      if (this.deps.watch) void this.watchUser(client);
      return client;
    })();
    try {
      return await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }

  private async watchUser(client: SecureClient): Promise<void> {
    if (this.stopped) return;
    try {
      const handle = await client.subscribe([{ topic: "user" }]);
      this.streamConnected = true;
      this.changed();
      for await (const _event of handle) {
        if (this.stopped) break;
        this.changed();
      }
    } catch {
      /* 断线期间由挂单轮询补偿，恢复后触发完整刷新。 */
    }
    this.streamConnected = false;
    if (!this.stopped)
      this.reconnect = setTimeout(() => {
        void this.watchUser(client);
      }, 5000);
  }

  async checkAccount() {
    this.readiness = undefined;
    const client = await this.connect();
    const [geo, closedOnly, cash, orders] = await Promise.all([
      this.deps.geo(),
      client.fetchClosedOnlyMode(),
      this.deps.allowance(client, { assetType: AssetType.COLLATERAL }),
      this.orders(),
    ]);
    const regionBlocked = classifyGeo(geo) === "fully_blocked";
    const balance = Number(cash.balance) / 1e6;
    if (!Number.isFinite(balance) || balance < 0)
      throw new TradingError("账户余额返回异常，请稍后重新检查");
    const reserved = orders
      .filter((o) => o.side === "BUY")
      .reduce(
        (total, o) =>
          total +
          Math.max(0, Number(o.originalSize) - Number(o.sizeMatched)) *
            Number(o.price),
        0,
      );
    const availableBalance = Math.max(0, balance - reserved);
    if (!Number.isFinite(availableBalance))
      throw new TradingError("挂单金额返回异常，请在官网核对");
    const collateralApproved = Object.values(cash.allowances).some(
      (v) => v > 0n,
    );
    this.closedOnly = closedOnly;
    this.readiness = {
      checkedAt: this.deps.now(),
      regionBlocked,
      closedOnly,
      balance,
      availableBalance,
      openOrders: orders.length,
      collateralApproved,
      canBuy:
        !regionBlocked &&
        !closedOnly &&
        collateralApproved &&
        availableBalance > 0,
    };
    return this.status();
  }

  async orders() {
    const client = await this.connect();
    const orders = [];
    for await (const page of client.listOpenOrders()) {
      orders.push(...page.items);
      if (orders.length > 10_000)
        throw new TradingError("挂单过多，请使用官方界面核对完整列表");
    }
    return orders;
  }

  private async check(draft: OrderDraft) {
    const client = await this.connect();
    const [market, book, geo, closedOnly, cash, inventory, orders] =
      await Promise.all([
        this.deps.getMarket(draft.conditionId),
        this.deps.getBook(draft.tokenId),
        this.deps.geo(),
        client.fetchClosedOnlyMode(),
        this.deps.allowance(client, { assetType: AssetType.COLLATERAL }),
        this.deps.allowance(client, {
          assetType: AssetType.CONDITIONAL,
          assetId: draft.tokenId,
        }),
        this.orders(),
      ]);
    if (classifyGeo(geo) === "fully_blocked")
      throw new TradingError(
        "当前地区的 API 不允许交易，终端已停止提交订单",
        "region_restricted",
        403,
      );
    this.closedOnly = closedOnly;
    if (closedOnly && draft.side === "BUY")
      throw new TradingError("此账户当前仅允许平仓", "closed_only", 403);
    const tokens = parseJsonArray(market.clobTokenIds);
    const tokenIndex = tokens.indexOf(draft.tokenId);
    if (
      tokenIndex < 0 ||
      book.conditionId.toLowerCase() !== draft.conditionId.toLowerCase()
    )
      throw new TradingError("市场与结果 token 不匹配");
    if (
      market.closed ||
      market.archived ||
      market.active === false ||
      market.acceptingOrders !== true
    )
      throw new TradingError("市场当前不接受订单");
    validateAgainstBook(draft, book);
    const reservedCash = orders
      .filter((o) => o.side === "BUY")
      .reduce(
        (s, o) =>
          s +
          Math.max(0, Number(o.originalSize) - Number(o.sizeMatched)) *
            Number(o.price),
        0,
      );
    const reservedShares = orders
      .filter((o) => o.side === "SELL" && o.assetId === draft.tokenId)
      .reduce(
        (s, o) =>
          s + Math.max(0, Number(o.originalSize) - Number(o.sizeMatched)),
        0,
      );
    const balance = Math.max(0, Number(cash.balance) / 1e6 - reservedCash);
    const availableShares = Math.max(
      0,
      Number(inventory.balance) / 1e6 - reservedShares,
    );
    const maxNotional =
      draft.kind === "market" && draft.side === "BUY"
        ? draft.quantity
        : draft.price * draft.quantity;
    if (draft.side === "BUY" && maxNotional > balance + 1e-8)
      throw new TradingError("可用余额不足（已扣除当前签名账户的买入挂单）");
    if (draft.side === "SELL" && draft.quantity > availableShares + 1e-8)
      throw new TradingError("可卖股数不足（已扣除当前签名账户的卖出挂单）");
    const allowance =
      draft.side === "BUY" ? cash.allowances : inventory.allowances;
    if (!Object.values(allowance).some((v) => v > 0n))
      throw new TradingError("钱包尚未完成交易授权，请先在官网或钱包中完成");
    const estimate = estimateFill(draft, book);
    if (draft.kind === "market" && estimate.shares === 0)
      throw new TradingError("价格保护范围内没有可成交的盘口");
    if (draft.timeInForce === "FOK" && estimate.remaining > 1e-7)
      throw new TradingError("当前盘口无法完全成交，请调整数量或价格保护");
    return {
      wallet: client.account.wallet,
      title: market.question,
      outcome: parseJsonArray(market.outcomes)[tokenIndex] ?? "",
      estimate,
      maxNotional,
      balance,
      availableShares,
    };
  }

  async preview(value: unknown): Promise<Preview> {
    const draft = parseDraft(value);
    const checked = await this.check(draft);
    for (const [id, p] of this.previews)
      if (p.expiresAt < this.deps.now()) this.previews.delete(id);
    if (this.previews.size >= 100)
      throw new TradingError("预览请求过多，请稍后重试");
    const preview = {
      ...checked,
      id: randomUUID(),
      draft,
      expiresAt: this.deps.now() + 30_000,
    };
    this.previews.set(preview.id, preview);
    return preview;
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.serial.then(fn, fn);
    this.serial = next.catch(() => {});
    return next;
  }

  async confirm(id: string) {
    return this.exclusive(async () => {
      const known = this.journal.get(id);
      if (known !== undefined) return known;
      if (this.journal.unresolved().length)
        throw new TradingError(
          "存在结果不确定的订单，请先核对挂单和成交",
          "order_unknown",
          409,
        );
      const preview = this.previews.get(id);
      if (!preview || preview.expiresAt <= this.deps.now())
        throw new TradingError(
          "预览已过期，请重新预览",
          "preview_expired",
          409,
        );
      const draft = preview.draft;
      await this.check(draft);
      if (preview.expiresAt <= this.deps.now())
        throw new TradingError(
          "复核耗时较长，预览已过期，请重试",
          "preview_expired",
          409,
        );
      const client = await this.connect();
      // 构单失败不会提交；仅 postOrder 存在网络结果不确定的情况。
      const signed =
        draft.kind === "limit"
          ? await client.createLimitOrder({
              assetId: draft.tokenId,
              side: draft.side === "BUY" ? OrderSide.BUY : OrderSide.SELL,
              price: draft.price,
              size: draft.quantity,
              postOnly: draft.postOnly,
              expiration: draft.expiration,
            })
          : draft.side === "BUY"
            ? await client.createMarketOrder({
                assetId: draft.tokenId,
                side: OrderSide.BUY,
                amount: draft.quantity,
                maxSpend: draft.quantity,
                maxPrice: draft.price,
                orderType:
                  draft.timeInForce === "FOK" ? OrderType.FOK : OrderType.FAK,
              })
            : await client.createMarketOrder({
                assetId: draft.tokenId,
                side: OrderSide.SELL,
                shares: draft.quantity,
                minPrice: draft.price,
                orderType:
                  draft.timeInForce === "FOK" ? OrderType.FOK : OrderType.FAK,
              });
      if (preview.expiresAt <= this.deps.now())
        throw new TradingError(
          "构单期间预览已过期，请重新预览",
          "preview_expired",
          409,
        );
      // 预览 ID 同时作为幂等键，落盘失败时绝不发送订单。
      await this.journal.reserve(id);
      this.previews.delete(id);
      try {
        // 低层接口只提交一次，不触发 SDK 自动授权和重新下单。
        const response = await client.postOrder(signed);
        await this.journal.finish(id, response);
        this.changed();
        return response;
      } catch (error) {
        await this.journal.unknown(id);
        this.changed();
        throw new TradingError(
          "提交结果不确定，请核对挂单和成交后再操作。" +
            redactString(error instanceof Error ? error.message : "网络异常"),
          "order_unknown",
          409,
        );
      }
    });
  }

  async dispatch(method: string, payload: unknown): Promise<unknown> {
    if (method === "status") return this.status();
    if (method === "connect") {
      return this.checkAccount();
    }
    if (method === "orders") return this.orders();
    if (method === "preview") return this.preview(payload);
    const p = payload as { id?: string; ids?: string[] };
    if (method === "confirm" && typeof p?.id === "string")
      return this.confirm(p.id);
    if (method === "result" && typeof p?.id === "string")
      return this.journal.get(p.id) ?? null;
    if (method === "acknowledge" && typeof p?.id === "string")
      return this.exclusive(async () => {
        await this.journal.acknowledge(p.id!);
        return this.status();
      });
    if (
      method === "cancel" &&
      Array.isArray(p?.ids) &&
      p.ids.length > 0 &&
      p.ids.length <= 1000 &&
      p.ids.every((id) => typeof id === "string" && id.length <= 200)
    ) {
      return this.exclusive(async () => {
        const result = await (
          await this.connect()
        ).cancelOrders({ orderIds: p.ids! });
        this.changed();
        return result;
      });
    }
    throw new TradingError("不支持的交易请求");
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.reconnect);
    await this.client?.closeSubscriptions();
  }
}
