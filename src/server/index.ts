import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { loadReadonlyConfig, ENDPOINTS } from "../core/config.js";
import { MarketStream, type StreamEvent } from "../core/stream.js";
import {
  listEvents,
  search,
  getEventById,
  getEventBySlug,
  getMarketByConditionId,
  type MarketSort,
} from "../core/gamma.js";
import {
  getPriceHistory,
  getOrderBook,
  type PriceInterval,
} from "../core/clob.js";
import {
  fetchAllPositions,
  listActivity,
  listTrades,
  valuableRedeemable,
} from "../core/account.js";
import { requestJson } from "../core/http.js";
import { redactString } from "../core/redact.js";
import { logger } from "../core/logger.js";
import { TradingError } from "../trading/domain.js";
import { TradingBridge } from "./trading-bridge.js";

const log = logger.child("server");
const __dirname = dirname(fileURLToPath(import.meta.url));
export interface ServerOptions {
  port: number;
  host: string;
  staticDir: string;
  maxSubscriptions?: number;
}
function integer(raw: string | null, fallback: number, max: number) {
  const v = Number(raw ?? fallback);
  return Number.isInteger(v) && v >= 0 ? Math.min(v, max) : fallback;
}
function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(body));
}
async function body(req: IncomingMessage): Promise<unknown> {
  if (!req.headers["content-type"]?.startsWith("application/json"))
    throw new TradingError("请使用 JSON 请求", "invalid_body", 415);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32_768)
      throw new TradingError("请求体过大", "invalid_body", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new TradingError("JSON 格式无效");
  }
}

export class Server {
  private http = createServer((req, res) => {
    void this.request(req, res);
  });
  private ws = new WebSocketServer({ noServer: true, maxPayload: 16_384 });
  private stream: Pick<
    MarketStream,
    | "start"
    | "stop"
    | "on"
    | "setTokens"
    | "getBook"
    | "getAllBooks"
    | "tokens"
    | "connected"
  >;
  private clients = new Map<WebSocket, Set<string>>();
  private subscriptionQueue: Promise<void> = Promise.resolve();
  private heartbeat?: NodeJS.Timeout;
  private token = randomBytes(32).toString("hex");
  private trading: Pick<TradingBridge, "request" | "close">;
  private categoryCache?: { expires: number; value: unknown };
  constructor(
    private readonly options: ServerOptions,
    deps: { stream?: Server["stream"]; trading?: Server["trading"] } = {},
  ) {
    this.stream = deps.stream ?? new MarketStream({ tokenIds: [] });
    this.trading =
      deps.trading ??
      new TradingBridge(() => this.broadcast({ type: "account_changed" }));
  }
  get port(): number {
    return (this.http.address() as { port: number }).port;
  }

  async start() {
    await this.stream.start();
    this.stream.on((event) => this.streamEvent(event));
    this.http.on("upgrade", (req, socket, head) => {
      if (
        !this.allowed(req) ||
        req.url !== "/ws/market" ||
        !this.originAllowed(req)
      ) {
        socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      this.ws.handleUpgrade(req, socket, head, (client) =>
        this.addClient(client),
      );
    });
    this.heartbeat = setInterval(() => {
      for (const client of this.clients.keys()) {
        if (client.readyState === WebSocket.OPEN) client.ping();
      }
      this.broadcast({
        type: "connection",
        connected: this.stream.connected,
        at: Date.now(),
      });
    }, 15_000);
    await new Promise<void>((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(this.options.port, this.options.host, resolve);
    });
    log.info(
      "控制台已启动 http://" + this.options.host + ":" + this.options.port,
    );
  }

  async stop() {
    clearInterval(this.heartbeat);
    this.trading.close();
    for (const client of this.clients.keys()) client.terminate();
    await this.subscriptionQueue.catch(() => {});
    await this.stream.stop();
    this.ws.close();
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
  }

  private allowed(req: IncomingMessage) {
    const port =
      (this.http.address() as { port?: number } | null)?.port ??
      this.options.port;
    return ["127.0.0.1:" + port, "localhost:" + port, "[::1]:" + port].includes(
      req.headers.host ?? "",
    );
  }
  private originAllowed(req: IncomingMessage) {
    return req.headers.origin === "http://" + req.headers.host;
  }
  private mutationAllowed(req: IncomingMessage) {
    const value = req.headers["x-terminal-token"];
    return (
      this.originAllowed(req) &&
      typeof value === "string" &&
      value.length === this.token.length &&
      timingSafeEqual(Buffer.from(value), Buffer.from(this.token))
    );
  }
  private broadcast(value: unknown, tokenId?: string) {
    const data = JSON.stringify(value);
    for (const [client, tokens] of this.clients) {
      if (tokenId && !tokens.has(tokenId)) continue;
      if (client.bufferedAmount > 1_000_000) {
        client.close(1013, "慢速连接，请重连");
        continue;
      }
      if (client.readyState === WebSocket.OPEN) client.send(data);
    }
  }
  private streamEvent(event: StreamEvent) {
    if ("tokenId" in event) {
      const book = this.stream.getBook(event.tokenId);
      if (book)
        this.broadcast(
          { type: "book", tokenId: event.tokenId, data: book },
          event.tokenId,
        );
    } else if (event.kind === "connected" || event.kind === "disconnected") {
      this.broadcast({
        type: "connection",
        connected: event.kind === "connected",
        at: Date.now(),
      });
    } else this.broadcast({ type: event.kind });
  }
  private syncSubscriptions() {
    this.subscriptionQueue = this.subscriptionQueue
      .catch(() => {})
      .then(async () => {
        const all = new Set<string>();
        for (const tokens of this.clients.values())
          for (const token of tokens) all.add(token);
        await this.stream.setTokens([...all]);
        for (const book of this.stream.getAllBooks())
          this.broadcast(
            { type: "book", tokenId: book.tokenId, data: book },
            book.tokenId,
          );
      })
      .catch((error) => {
        log.warn("订阅失败", error);
        this.broadcast({ type: "connection", connected: false });
      });
  }
  private addClient(client: WebSocket) {
    this.clients.set(client, new Set());
    client.send(
      JSON.stringify({ type: "connection", connected: this.stream.connected }),
    );
    let alive = true;
    client.on("pong", () => {
      alive = true;
    });
    const timer = setInterval(() => {
      if (!alive) client.terminate();
      alive = false;
    }, 45_000);
    client.on("message", (raw, binary) => {
      if (binary) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          tokenIds?: unknown;
        };
        if (msg.type !== "subscribe" || !Array.isArray(msg.tokenIds)) return;
        const tokens = [...new Set(msg.tokenIds)];
        if (
          tokens.length > 32 ||
          !tokens.every((t) => typeof t === "string" && /^\d{1,78}$/.test(t))
        ) {
          client.send(
            JSON.stringify({
              type: "error",
              message: "订阅列表无效或超过 32 个结果",
            }),
          );
          return;
        }
        const union = new Set(tokens);
        for (const [other, ids] of this.clients)
          if (other !== client) for (const id of ids) union.add(id);
        if (union.size > (this.options.maxSubscriptions ?? 100)) {
          client.send(
            JSON.stringify({ type: "error", message: "当前市场订阅已达上限" }),
          );
          return;
        }
        this.clients.set(client, new Set(tokens as string[]));
        this.syncSubscriptions();
      } catch {
        client.send(
          JSON.stringify({ type: "error", message: "订阅消息格式无效" }),
        );
      }
    });
    client.on("error", () => {});
    client.once("close", () => {
      clearInterval(timer);
      this.clients.delete(client);
      this.syncSubscriptions();
    });
  }

  private async request(req: IncomingMessage, res: ServerResponse) {
    try {
      if (
        !this.allowed(req) ||
        req.headers["sec-fetch-site"] === "cross-site"
      ) {
        json(res, 403, { error: "仅允许本机同源访问" });
        return;
      }
      const url = new URL(req.url ?? "/", "http://" + req.headers.host);
      const p = url.pathname,
        q = url.searchParams;
      if (req.method !== "GET") {
        if (req.method !== "POST" || !p.startsWith("/api/trading/")) {
          json(res, 405, { error: "不支持此请求方法" });
          return;
        }
        if (!this.mutationAllowed(req)) {
          json(res, 403, { error: "页面会话已失效，请刷新后再操作" });
          return;
        }
        const method = p.slice("/api/trading/".length);
        if (
          !["connect", "preview", "confirm", "cancel", "acknowledge"].includes(
            method,
          )
        ) {
          json(res, 404, { error: "接口不存在" });
          return;
        }
        json(res, 200, await this.trading.request(method, await body(req)));
        return;
      }
      if (!p.startsWith("/api/")) {
        const names: Record<string, [string, string]> = {
          "/": ["index.html", "text/html"],
          "/app.js": ["app.js", "text/javascript"],
          "/style.css": ["style.css", "text/css"],
        };
        const target = names[p];
        if (!target) {
          json(res, 404, { error: "页面不存在" });
          return;
        }
        const content = await readFile(join(this.options.staticDir, target[0]));
        res.writeHead(200, {
          "Content-Type": target[1] + "; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy":
            "default-src 'self'; connect-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
          "Referrer-Policy": "no-referrer",
        });
        res.end(content);
        return;
      }
      if (p === "/api/health") {
        json(res, 200, {
          ok: true,
          subscriptions: this.stream.tokens.length,
          clients: this.clients.size,
          connected: this.stream.connected,
        });
        return;
      }
      if (p === "/api/config") {
        const config = loadReadonlyConfig();
        json(res, 200, {
          walletAddress: config.walletAddress,
          csrfToken: this.token,
        });
        return;
      }
      if (
        p === "/api/trading/status" ||
        p === "/api/trading/orders" ||
        p === "/api/trading/result"
      ) {
        json(
          res,
          200,
          await this.trading.request(p.split("/").pop()!, { id: q.get("id") }),
        );
        return;
      }
      if (p === "/api/categories") {
        if (!this.categoryCache || this.categoryCache.expires < Date.now()) {
          const categories = [
            ["politics", "政治"],
            ["sports", "体育"],
            ["crypto", "加密货币"],
            ["economics", "经济"],
            ["finance", "金融"],
            ["tech", "科技"],
            ["culture", "文化"],
            ["world", "国际"],
          ];
          const values = await Promise.all(
            categories.map(async ([slug, label]) => {
              try {
                const tag = await requestJson<{ id: string }>(
                  ENDPOINTS.gamma + "/tags/slug/" + slug,
                  { maxRetries: 0 },
                );
                return { id: tag.id, slug, label };
              } catch {
                return null;
              }
            }),
          );
          this.categoryCache = {
            expires: Date.now() + 3600_000,
            value: values.filter(Boolean),
          };
        }
        json(res, 200, this.categoryCache.value);
        return;
      }
      if (p === "/api/markets") {
        const limit = Math.max(1, integer(q.get("limit"), 24, 50));
        const offset = integer(q.get("offset"), 0, 100_000);
        const allowed = [
          "volume24hr",
          "volume",
          "liquidity",
          "endDate",
          "createdAt",
        ];
        const order = allowed.includes(q.get("order") ?? "")
          ? q.get("order")!
          : "volume24hr";
        const events = await listEvents({
          limit,
          offset,
          order: order as MarketSort,
          ascending: order === "endDate",
          activeOnly: q.get("closed") !== "1",
          ...(q.get("tag") ? { tagId: q.get("tag")! } : {}),
        });
        json(res, 200, {
          events,
          hasMore: events.length === limit,
          nextOffset: offset + limit,
        });
        return;
      }
      if (p === "/api/search") {
        const term = q.get("q")?.trim();
        if (!term || term.length > 200)
          throw new TradingError("请输入 1 到 200 个字符");
        const result = await search(term, {
          limitPerType: 24,
          page: Math.max(1, integer(q.get("page"), 1, 1000)),
          eventsStatus: "active",
        });
        json(res, 200, result);
        return;
      }
      if (p === "/api/event") {
        if (!q.get("slug") && !q.get("id"))
          throw new TradingError("缺少事件标识");
        json(
          res,
          200,
          q.get("id")
            ? await getEventById(q.get("id")!)
            : await getEventBySlug(q.get("slug")!),
        );
        return;
      }
      if (p === "/api/market") {
        if (!/^0x[0-9a-fA-F]{64}$/.test(q.get("conditionId") ?? ""))
          throw new TradingError("市场标识无效");
        json(res, 200, await getMarketByConditionId(q.get("conditionId")!));
        return;
      }
      if (p === "/api/book" || p === "/api/history") {
        const tokenId = q.get("tokenId") ?? "";
        if (!/^\d{1,78}$/.test(tokenId)) throw new TradingError("token 无效");
        if (p === "/api/book") {
          json(res, 200, await getOrderBook(tokenId));
          return;
        }
        const interval = q.get("interval") ?? "1d";
        if (!["1h", "6h", "1d", "1w", "1m", "max"].includes(interval))
          throw new TradingError("历史区间无效");
        json(
          res,
          200,
          await getPriceHistory(tokenId, {
            interval: interval as PriceInterval,
          }),
        );
        return;
      }
      const wallet = loadReadonlyConfig().walletAddress;
      if (p === "/api/positions") {
        const all = wallet
          ? await fetchAllPositions({ user: wallet, includeRedeemable: true })
          : [];
        const redeemable = all.filter((v) => v.status === "REDEEMABLE");
        json(res, 200, {
          open: all.filter((v) => v.status !== "REDEEMABLE"),
          redeemable,
          valuable: valuableRedeemable(redeemable),
        });
        return;
      }
      if (p === "/api/activity") {
        json(
          res,
          200,
          wallet
            ? await listActivity({
                user: wallet,
                limit: 50,
                cursor: q.get("cursor") ?? undefined,
              })
            : { data: [], hasMore: false },
        );
        return;
      }
      if (p === "/api/trades") {
        json(
          res,
          200,
          await listTrades({ limit: 50, cursor: q.get("cursor") ?? undefined }),
        );
        return;
      }
      json(res, 404, { error: "接口不存在" });
    } catch (error) {
      const status = error instanceof TradingError ? error.status : 502;
      json(res, status, {
        error: redactString(
          error instanceof Error ? error.message : "请求失败",
        ).slice(0, 600),
        code: error instanceof TradingError ? error.code : "upstream_error",
      });
    }
  }
}
export { __dirname };
