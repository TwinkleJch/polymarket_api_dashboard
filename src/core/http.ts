/**
 * HTTP 层 —— 重试、超时、限流头解析。
 *
 * 三个必须处理的东西，都是踩过才知道的：
 *
 *   1. HTTP 425 —— 撮合引擎重启时返回。属于临时错误，必须指数退避重试。
 *      但注意：订单提交的重试有个陷阱，SignedOrder 在提交时会被消费，
 *      每次重试都得重新构建重新签名。这个约束在 trading 模块里处理。
 *
 *   2. 限流是「排队延迟而非拒绝」—— 超限的请求会被 Cloudflare 挂起而不是
 *      立刻返回 429。所以本地超时设置过短反而会把正常排队的请求判成失败。
 *
 *   3. 响应头 Poly-RateLimit-* 能读到令牌桶余额，做主动退避比撞墙好。
 */

import { logger } from './logger.js';

const log = logger.child('http');

/** 服务端返回的对我们友好的错误。 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly statusText: string,
    readonly url: string,
    readonly body: string,
  ) {
    super(`${status} ${statusText} — ${url}`);
    this.name = 'HttpError';
  }

  /** 5xx、425、以及限流相关都值得重试。 */
  get retryable(): boolean {
    return this.status === 425 || this.status === 429 || this.status >= 500;
  }
}

export class TimeoutError extends Error {
  constructor(
    readonly url: string,
    readonly ms: number,
  ) {
    super(`请求超时（${ms}ms）— ${url}`);
    this.name = 'TimeoutError';
  }
}

export interface RateLimitInfo {
  /** 剩余令牌，可能为负（高等级账户允许欠额）。 */
  remaining: number | undefined;
  /** 是否处于限流警告状态 —— 说明账号还在试运行期。 */
  warning: boolean;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** query 参数。值为 undefined 的项会被跳过。 */
  query?: Record<string, string | number | boolean | undefined | null>;
  /** 请求体。会被 JSON 序列化。注意：签名计算需要精确的序列化结果。 */
  body?: unknown;
  headers?: Record<string, string>;
  /** 单次尝试超时，默认 30 秒。限流排队时可能较长，别设太小。 */
  timeoutMs?: number;
  /** 最大重试次数（不含首次），默认 3。 */
  maxRetries?: number;
  /** 是否打印请求日志。高频轮询时要关掉。 */
  verbose?: boolean;
}

/** 把 query 对象拼成 query string。 */
export function buildQueryString(
  query: Record<string, string | number | boolean | undefined | null>,
): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

/**
 * 计算签名用的「路径」。
 *
 * ⚠️ 关键细节：查询参数不计入签名路径。这是最容易踩的坑之一 ——
 * 如果把 ?foo=bar 一起签进去，服务端算出来的签名跟你的不一致，
 * 会得到一个含糊的认证失败，很难查。
 */
export function signingPath(path: string): string {
  const q = path.indexOf('?');
  return q === -1 ? path : path.slice(0, q);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 指数退避 + 抖动。抖动很重要：避免多进程同时重试造成尖峰。 */
function backoffDelay(attempt: number, baseMs = 500, capMs = 15_000): number {
  const exponential = Math.min(capMs, baseMs * 2 ** attempt);
  const jitter = Math.random() * exponential * 0.25;
  return Math.round(exponential * 0.75 + jitter);
}

function parseRateLimit(headers: Headers): RateLimitInfo {
  const remaining = headers.get('Poly-RateLimit-Remaining');
  const warning = headers.get('Poly-RateLimit-Warning');
  return {
    remaining: remaining === null ? undefined : Number.parseInt(remaining, 10),
    warning: warning === 'true',
  };
}

/** 最近一次响应的限流信息，供上层做主动退避。 */
let lastRateLimit: RateLimitInfo = { remaining: undefined, warning: false };
export function getLastRateLimit(): RateLimitInfo {
  return lastRateLimit;
}

/**
 * 发一个请求，失败时按策略重试。
 *
 * 返回解析后的 JSON。调用方若需要原始文本（比如签名校验场景），用 requestRaw。
 */
export async function requestJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const raw = await requestRaw(url, options);
  if (raw === '') return undefined as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`响应不是合法 JSON — ${url}\n前 200 字符: ${raw.slice(0, 200)}`);
  }
}

/**
 * 发一个请求，返回原始响应文本。
 *
 * 交易签名场景要用这个：签名是对「实际发送的 body 字节」计算的，
 * 所以必须能拿到精确的序列化结果，不能经过任何重新序列化。
 */
export async function requestRaw(
  url: string,
  options: RequestOptions = {},
): Promise<string> {
  const {
    method = 'GET',
    query,
    body,
    headers = {},
    timeoutMs = 30_000,
    maxRetries = 3,
    verbose = false,
  } = options;

  const fullUrl = query ? `${url}${buildQueryString(query)}` : url;
  const serializedBody = body === undefined ? undefined : JSON.stringify(body);

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (verbose) log.debug(`${method} ${fullUrl}`);

      const response = await fetch(fullUrl, {
        method,
        headers: {
          Accept: 'application/json',
          ...(serializedBody === undefined
            ? {}
            : { 'Content-Type': 'application/json' }),
          'User-Agent': 'polymarket-tool/0.1',
          ...headers,
        },
        ...(serializedBody === undefined ? {} : { body: serializedBody }),
        signal: controller.signal,
      });

      clearTimeout(timer);
      lastRateLimit = parseRateLimit(response.headers);

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        const err = new HttpError(response.status, response.statusText, fullUrl, text);

        // 425 有专门的含义，单独提示，因为它容易被误判成不可恢复错误。
        if (response.status === 425) {
          log.warn(`撮合引擎重启中（425），第 ${attempt + 1} 次重试将在退避后发起`);
        }

        if (!err.retryable || attempt === maxRetries) throw err;

        const delay = backoffDelay(attempt);
        if (verbose) log.debug(`${response.status}，${delay}ms 后重试（第 ${attempt + 1} 次）`);
        await sleep(delay);
        lastError = err;
        continue;
      }

      return await response.text();
    } catch (error) {
      clearTimeout(timer);

      if (error instanceof HttpError) throw error;

      const isAbort = error instanceof Error && error.name === 'AbortError';
      const normalized = isAbort ? new TimeoutError(fullUrl, timeoutMs) : error;

      if (attempt === maxRetries) throw normalized;

      const delay = backoffDelay(attempt);
      if (verbose) {
        log.debug(
          `${isAbort ? '超时' : '网络错误'}，${delay}ms 后重试（第 ${attempt + 1} 次）`,
        );
      }
      await sleep(delay);
      lastError = normalized;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
