/**
 * 服务端 —— 给网页控制台供数据的 HTTP + WebSocket 服务。
 *
 * 架构要点：
 *
 *   1. **凭证不出服务端**。这个进程只用公开数据（市场、盘口、自己的持仓
 *      查得到的东西）。带私钥的交易服务是**另一个进程**，通过本地接口通信。
 *      这样即使网页端被入侵，也拿不到任何能动的凭证。
 *
 *   2. **WS 多路复用**。所有前端 WS 客户端共享**一条**到交易所的订阅，
 *      由 MarketStream 维护订单簿状态，再广播变化。而不是每个前端各连一条。
 *
 *   3. **不做认证**。本地工具，绑定 127.0.0.1。要暴露到公网必须先加认证层 ——
 *      这个在 README 里明确写出来，避免以后忘了。
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname, normalize } from 'node:path';

import { loadReadonlyConfig } from '../core/config.js';
import { logger } from '../core/logger.js';
import { MarketStream, type StreamEvent } from '../core/stream.js';
import { runGeoCheck } from '../core/geoblock.js';
import { listEvents, search, getEventById, getEventBySlug, type MarketSort } from '../core/gamma.js';
import { getPriceHistory, type PriceInterval } from '../core/clob.js';
import {
  fetchAllPositions,
  listActivity,
  listTrades,
  valuableRedeemable,
  type ActivityType,
} from '../core/account.js';

const log = logger.child('server');

/** 把 query 参数解析成有界的整数，防止前端传 limit=999999。 */
function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface ServerOptions {
  port: number;
  host: string;
  /** 前端静态文件目录。 */
  staticDir: string;
  /** 默认订阅的 token 数量上限 —— 防止前端一次订阅几千个把服务端拖垮。 */
  maxSubscriptions?: number;
}

/** 统一的 JSON 响应。 */
function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    // 本地工具，但顺手禁掉缓存免得调试时看到旧数据
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function error(res: ServerResponse, status: number, message: string): void {
  json(res, status, { error: message });
}

/** 读取请求体，限制大小防止内存被灌爆。 */
async function readBody(req: IncomingMessage, maxBytes = 1_000_000): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > maxBytes) throw new Error('请求体过大');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// -------------------------------------------------------------- WS 连接管理

interface WsClient {
  id: number;
  socket: Socket;
  tokens: Set<string>;
  /** 只推送用户关心的 token 的更新。 */
  send(data: string): void;
}

/**
 * 极简 WebSocket 实现。
 *
 * 不引 ws 包的原因：我们只需要「服务端单向推送 JSON」这一个能力，
 * 不需要完整协议（分片、压缩、扩展协商）。手写握手 + 帧编码大概 100 行，
 * 换掉一个依赖是划算的。
 *
 * 支持：文本帧、ping/pong、关闭帧。
 * 不支持：二进制帧、分片、permessage-deflate。够用。
 */
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

import { createHash } from 'node:crypto';

function wsAccept(key: string): string {
  return createHash('sha1')
    .update(key + WS_MAGIC)
    .digest('base64');
}

/** 编码一个文本帧（服务端 → 客户端，不需要掩码）。 */
function wsEncodeText(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;

  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + text opcode
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** 编码 pong 帧。 */
function wsEncodePong(payload: Buffer): Buffer {
  const header = Buffer.alloc(2);
  header[0] = 0x8a;
  header[1] = payload.length > 125 ? 0 : payload.length;
  return Buffer.concat([header, payload.slice(0, 125)]);
}

/** 编码 close 帧。 */
function wsEncodeClose(code: number): Buffer {
  const header = Buffer.alloc(4);
  header[0] = 0x88;
  header[1] = 2;
  header.writeUInt16BE(code, 2);
  return header;
}

/**
 * 解析客户端帧。只处理我们需要的：text（订阅消息）、close、ping。
 * 客户端帧**必须**带掩码，长度在 4 字节头里（假设小消息，不做扩展长度解析）。
 */
function wsDecode(
  buffer: Buffer,
): { opcode: number; payload: string } | undefined {
  if (buffer.length < 2) return undefined;
  const first = buffer[0];
  const second = buffer[1];
  if (first === undefined || second === undefined) return undefined;

  const opcode = first & 0x0f;
  const masked = (second & 0x80) !== 0;
  let len = second & 0x7f;
  let offset = 2;

  if (len === 126) {
    if (buffer.length < 4) return undefined;
    len = buffer.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buffer.length < 10) return undefined;
    len = Number(buffer.readBigUInt64BE(2));
    offset = 10;
  }

  let maskKey: Buffer | undefined;
  if (masked) {
    if (buffer.length < offset + 4) return undefined;
    maskKey = buffer.subarray(offset, offset + 4);
    offset += 4;
  }

  if (buffer.length < offset + len) return undefined;
  let payload = buffer.subarray(offset, offset + len);

  if (maskKey !== undefined) {
    const unmasked = Buffer.alloc(len);
    for (let i = 0; i < len; i++) {
      unmasked[i] = (payload[i] ?? 0) ^ (maskKey[i % 4] ?? 0);
    }
    payload = unmasked;
  }

  return { opcode, payload: payload.toString('utf8') };
}

// -------------------------------------------------------------- 服务主体

export class Server {
  #options: ServerOptions;
  #stream: MarketStream | undefined;
  #http: ReturnType<typeof createServer> | undefined;
  #clients = new Map<number, WsClient>();
  #nextClientId = 1;
  #unsubscribeStream: (() => void) | undefined;

  constructor(options: ServerOptions) {
    this.#options = options;
  }

  async start(): Promise<void> {
    // 启动时先拉一批热门市场作为默认订阅，让首个连接的客户端立刻有数据
    const stream = new MarketStream({ tokenIds: [] });
    this.#stream = stream;
    this.#unsubscribeStream = stream.on((event) => this.#broadcast(event));
    await stream.start();

    const server = createServer((req, res) => {
      void this.#handleRequest(req, res);
    });

    server.on('upgrade', (req, socket, head) => {
      this.#handleUpgrade(req, socket as Socket, head);
    });

    this.#http = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#options.port, this.#options.host, () => resolve());
    });

    const { host, port } = this.#options;
    log.info(`服务已启动 http://${host}:${port}`);
    log.info(`WebSocket 端点 ws://${host}:${port}/ws/market`);
  }

  async stop(): Promise<void> {
    this.#unsubscribeStream?.();
    for (const client of this.#clients.values()) {
      try {
        client.socket.write(wsEncodeClose(1001));
        client.socket.end();
      } catch {
        // 关闭时的错误无所谓
      }
    }
    this.#clients.clear();
    await this.#stream?.stop();

    const server = this.#http;
    if (server !== undefined) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  /** 把交易所事件广播给关心该 token 的前端。 */
  #broadcast(event: StreamEvent): void {
    if (this.#clients.size === 0) return;

    // 只广播跟盘口状态有关的、对前端有意义的
    let payload: unknown;
    let tokenId: string | undefined;

    switch (event.kind) {
      case 'book':
        tokenId = event.tokenId;
        payload = { type: 'book', tokenId: event.tokenId, data: event.state };
        break;

      case 'price_change':
        tokenId = event.tokenId;
        payload = {
          type: 'price_change',
          tokenId: event.tokenId,
          price: event.price,
          size: event.size,
          side: event.side,
          bestBid: event.bestBid,
          bestAsk: event.bestAsk,
        };
        break;

      case 'best_bid_ask':
        tokenId = event.tokenId;
        payload = {
          type: 'best_bid_ask',
          tokenId: event.tokenId,
          bestBid: event.bestBid,
          bestAsk: event.bestAsk,
        };
        break;

      case 'last_trade':
        tokenId = event.tokenId;
        payload = {
          type: 'last_trade',
          tokenId: event.tokenId,
          price: event.price,
          size: event.size,
          side: event.side,
        };
        break;

      case 'tick_size_change':
        tokenId = event.tokenId;
        payload = {
          type: 'tick_size_change',
          tokenId: event.tokenId,
          oldTickSize: event.oldTickSize,
          newTickSize: event.newTickSize,
        };
        break;

      case 'market_resolved':
        // 结算事件没有 tokenId，广播给所有人
        payload = {
          type: 'market_resolved',
          conditionId: event.conditionId,
          winningOutcome: event.winningOutcome,
        };
        break;

      case 'connected':
      case 'disconnected':
        payload = { type: event.kind, reason: 'reason' in event ? event.reason : undefined };
        break;
    }

    if (payload === undefined) return;
    const text = JSON.stringify(payload);

    for (const client of this.#clients.values()) {
      // 结算和连接状态是全局的，所有人都收；其余按订阅过滤
      if (tokenId !== undefined && !client.tokens.has(tokenId)) continue;
      client.send(text);
    }
  }

  // ------------------------------------------------------------ HTTP 路由

  async #handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname;

    try {
      // ---- 静态文件 ----
      if (!path.startsWith('/api/')) {
        await this.#serveStatic(path, res);
        return;
      }

      // ---- API ----
      if (path === '/api/health') {
        json(res, 200, { ok: true, subscriptions: this.#stream?.tokens.length ?? 0, clients: this.#clients.size });
        return;
      }

      if (path === '/api/geo') {
        const result = await runGeoCheck();
        json(res, 200, result);
        return;
      }

      if (path === '/api/config') {
        // 只暴露无害的配置给前端
        const config = loadReadonlyConfig();
        json(res, 200, {
          walletAddress: config.walletAddress,
          tradingEnabled: false, // 交易功能未启用，前端据此隐藏下单界面
        });
        return;
      }

      if (path === '/api/subscriptions' && req.method === 'POST') {
        const body = await readBody(req);
        const parsed = JSON.parse(body) as { tokenIds?: unknown };
        const tokenIds = Array.isArray(parsed.tokenIds)
          ? parsed.tokenIds.filter((t): t is string => typeof t === 'string')
          : [];
        await this.#stream?.setTokens(tokenIds);
        json(res, 200, { ok: true, count: this.#stream?.tokens.length ?? 0 });
        return;
      }

      if (path === '/api/books') {
        json(res, 200, this.#stream?.getAllBooks() ?? []);
        return;
      }

      // ---- 市场发现 ----

      if (path === '/api/markets') {
        const events = await listEvents({
          limit: clampInt(url.searchParams.get('limit'), 30, 1, 100),
          order: (url.searchParams.get('order') ?? 'volume24hr') as MarketSort,
          activeOnly: url.searchParams.get('all') !== '1',
          tradeableOnly: url.searchParams.get('tradeable') === '1',
          ...(url.searchParams.get('tag') ? { tagSlug: url.searchParams.get('tag') as string } : {}),
        });
        json(res, 200, events);
        return;
      }

      if (path === '/api/search') {
        const q = url.searchParams.get('q');
        if (!q) {
          error(res, 400, '缺少 q 参数');
          return;
        }
        const result = await search(q, {
          limitPerType: clampInt(url.searchParams.get('limit'), 15, 1, 50),
        });
        json(res, 200, result);
        return;
      }

      if (path === '/api/event') {
        const slug = url.searchParams.get('slug');
        const id = url.searchParams.get('id');
        if (!slug && !id) {
          error(res, 400, '需要 slug 或 id');
          return;
        }
        json(res, 200, id ? await getEventById(id) : await getEventBySlug(slug as string));
        return;
      }

      if (path === '/api/history') {
        const tokenId = url.searchParams.get('tokenId');
        if (!tokenId) {
          error(res, 400, '缺少 tokenId');
          return;
        }
        const interval = (url.searchParams.get('interval') ?? '1d') as PriceInterval;
        json(res, 200, await getPriceHistory(tokenId, { interval }));
        return;
      }

      // ---- 账户 ----

      if (path === '/api/positions') {
        const config = loadReadonlyConfig();
        if (config.walletAddress === undefined) {
          json(res, 200, { open: [], redeemable: [], valuable: [] });
          return;
        }

        // ⚠️ 不能只查 OPEN —— 服务端的 status=OPEN 会把已结算未赎回的
        // 也一起返回（实测：4 个真持仓 + 53 个 REDEEMABLE）。所以这里
        // 拉全部再在本地分组，一次请求拿到所有需要的东西。
        const all = await fetchAllPositions({
          user: config.walletAddress,
          includeRedeemable: true,
        });

        const open = all.filter((p) => p.status !== 'REDEEMABLE');
        const redeemable = all.filter((p) => p.status === 'REDEEMABLE');
        // 可赎回里真正还有价值的（赢单没领）—— 这才值得提醒
        const valuable = valuableRedeemable(redeemable);

        json(res, 200, { open, redeemable, valuable });
        return;
      }

      if (path === '/api/activity') {
        const config = loadReadonlyConfig();
        if (config.walletAddress === undefined) {
          json(res, 200, { data: [], hasMore: false });
          return;
        }
        const type = url.searchParams.get('type') as ActivityType | null;
        const page = await listActivity({
          user: config.walletAddress,
          limit: clampInt(url.searchParams.get('limit'), 50, 1, 500),
          ...(type === null ? {} : { type }),
        });
        json(res, 200, page);
        return;
      }

      if (path === '/api/trades') {
        const min = url.searchParams.get('min');
        const page = await listTrades({
          limit: clampInt(url.searchParams.get('limit'), 50, 1, 500),
          ...(min === null ? {} : { filterAmount: Number.parseFloat(min) }),
        });
        json(res, 200, page);
        return;
      }

      error(res, 404, `未找到 ${path}`);
    } catch (err) {
      log.error(`${req.method} ${path} 处理失败:`, err);
      error(res, 500, err instanceof Error ? err.message : String(err));
    }
  }

  /** 提供前端静态文件。 */
  async #serveStatic(path: string, res: ServerResponse): Promise<void> {
    // 目录穿越防护：normalize 之后必须仍在 staticDir 之内
    const relative = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
    const target = normalize(join(this.#options.staticDir, relative));

    if (!target.startsWith(normalize(this.#options.staticDir))) {
      error(res, 403, '路径非法');
      return;
    }

    try {
      const content = await readFile(target);
      const type =
        {
          '.html': 'text/html; charset=utf-8',
          '.js': 'text/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.json': 'application/json; charset=utf-8',
          '.svg': 'image/svg+xml',
          '.ico': 'image/x-icon',
        }[extname(target)] ?? 'application/octet-stream';

      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(content);
    } catch {
      error(res, 404, '文件不存在');
    }
  }

  // ------------------------------------------------------------ WS 升级

  #handleUpgrade(req: IncomingMessage, socket: Socket, _head: Buffer): void {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    if (url.pathname !== '/ws/market') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${wsAccept(key)}\r\n\r\n`,
    );

    const id = this.#nextClientId++;
    const client: WsClient = {
      id,
      socket,
      tokens: new Set(),
      send: (data: string) => {
        try {
          socket.write(wsEncodeText(data));
        } catch {
          // 写失败说明连接已断，由 close 事件清理
        }
      },
    };
    this.#clients.set(id, client);

    // 默认订阅当前服务端已订阅的全部 token —— 前端连上就有数据
    for (const tokenId of this.#stream?.tokens ?? []) client.tokens.add(tokenId);

    // 把现有盘口立刻推给新客户端，不用等下一次变化
    for (const book of this.#stream?.getAllBooks() ?? []) {
      client.send(JSON.stringify({ type: 'book', tokenId: book.tokenId, data: book }));
    }

    log.debug(`WS 客户端 #${id} 已连接（共 ${this.#clients.size} 个）`);

    let buffer = Buffer.alloc(0);

    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);

      for (;;) {
        const frame = wsDecode(buffer);
        if (frame === undefined) break;

        // 简化处理：一帧一消息，不等长度精确切分
        // 我们的客户端只发小的 JSON 订阅消息，这个假设成立
        buffer = Buffer.alloc(0);

        if (frame.opcode === 0x8) {
          socket.write(wsEncodeClose(1000));
          socket.end();
          return;
        }

        if (frame.opcode === 0x9) {
          socket.write(wsEncodePong(Buffer.from(frame.payload)));
          continue;
        }

        if (frame.opcode === 0x1) {
          try {
            const msg = JSON.parse(frame.payload) as { type?: string; tokenIds?: unknown };
            if (msg.type === 'subscribe' && Array.isArray(msg.tokenIds)) {
              const tokens = msg.tokenIds.filter((t): t is string => typeof t === 'string');
              client.tokens = new Set(tokens);
              // 顺带把服务端订阅也更新了 —— 单用户工具，前端就是唯一订阅方
              void this.#stream?.setTokens(tokens);
              client.send(JSON.stringify({ type: 'subscribed', count: tokens.length }));
            } else if (msg.type === 'ping') {
              client.send(JSON.stringify({ type: 'pong', t: Date.now() }));
            }
          } catch {
            // 坏消息忽略，不因为一条脏数据断开连接
          }
        }
      }
    });

    const cleanup = (): void => {
      this.#clients.delete(id);
      log.debug(`WS 客户端 #${id} 已断开（剩 ${this.#clients.size} 个）`);
    };

    socket.on('close', cleanup);
    socket.on('error', cleanup);
    // 30 秒没收到数据就认定客户端已死（前端会定期发 ping）
    socket.setTimeout(60_000, () => {
      try {
        socket.write(wsEncodeClose(1001));
      } catch {
        // 忽略
      }
      socket.destroy();
    });
  }
}

export { __dirname };
