/**
 * 日志 —— 所有输出都必须经过这里，因为这里是脱敏生效的地方。
 *
 * 直接 console.log 一个 config 对象就会泄露私钥，所以规则是：
 * 业务代码不碰 console，一律走 logger。logger 在写出前对参数做脱敏。
 */

import { redact, redactString } from './redact.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const LEVEL_LABEL: Record<LogLevel, string> = {
  debug: 'DBG',
  info: 'INF',
  warn: 'WRN',
  error: 'ERR',
};

/** 不同级别给终端上不同颜色。检测不到 TTY 时自动降级为无颜色。 */
const LEVEL_COLOR: Record<LogLevel, string> = {
  debug: '\x1b[90m',
  info: '\x1b[36m',
  warn: '\x1b[33m',
  error: '\x1b[31m',
};

const RESET = '\x1b[0m';
const DIM = '\x1b[2m';

let currentLevel: LogLevel = (() => {
  const raw = process.env['LOG_LEVEL']?.toLowerCase();
  if (raw && raw in LEVEL_RANK) return raw as LogLevel;
  return 'info';
})();

let useColor = process.stdout.isTTY === true;

export function setLogLevel(level: LogLevel): void {
  currentLevel = level;
}

/** 关闭时方便测试断言输出，或让 CLI 输出干净的数据。 */
export function setColorEnabled(enabled: boolean): void {
  useColor = enabled;
}

function paint(level: LogLevel, text: string): string {
  return useColor ? `${LEVEL_COLOR[level]}${text}${RESET}` : text;
}

function dim(text: string): string {
  return useColor ? `${DIM}${text}${RESET}` : text;
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/**
 * 把任意参数渲染成一行文本。
 *
 * 字符串原样输出（但做私钥子串替换），其余走 redact 后 JSON 化。
 * JSON 化失败时退回 String()，绝不因为日志本身而抛错。
 */
function render(args: readonly unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === 'string') return redactString(arg);
      if (arg instanceof Error) {
        const r = redact(arg) as { message: string };
        return r.message;
      }
      if (typeof arg === 'number' || typeof arg === 'boolean' || arg === null) {
        return String(arg);
      }
      try {
        return JSON.stringify(redact(arg), null, 0) ?? String(arg);
      } catch {
        return '[unserializable]';
      }
    })
    .join(' ');
}

function write(level: LogLevel, args: readonly unknown[]): void {
  if (LEVEL_RANK[level] < LEVEL_RANK[currentLevel]) return;

  const line = `${dim(timestamp())} ${paint(level, LEVEL_LABEL[level])} ${render(args)}`;
  // 日志走 stderr，这样 CLI 的 stdout 可以保持纯净、可管道给别的工具。
  process.stderr.write(`${line}\n`);
}

export interface Logger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  /** 派生一个带前缀的子 logger，例如 http 请求日志。 */
  child(scope: string): Logger;
}

function makeLogger(prefix: string | undefined): Logger {
  const tag = prefix === undefined ? '' : `${dim(`[${prefix}]`)} `;
  const wrap =
    (level: LogLevel) =>
    (...args: unknown[]): void => {
      if (prefix === undefined) {
        write(level, args);
      } else {
        write(level, [tag, ...args]);
      }
    };
  return {
    debug: wrap('debug'),
    info: wrap('info'),
    warn: wrap('warn'),
    error: wrap('error'),
    child: (scope: string) => makeLogger(prefix === undefined ? scope : `${prefix}:${scope}`),
  };
}

export const logger: Logger = makeLogger(undefined);

/**
 * 打印一段面向用户的输出（不走日志前缀，不进 stderr）。
 *
 * 用于 CLI 的表格、JSON 结果这类「程序输出」而非「运行日志」。
 */
export function output(text: string): void {
  process.stdout.write(`${text}\n`);
}

/** 把值序列化成适合打印的 JSON —— 自动处理 BigInt，并做脱敏。 */
export function prettyJson(value: unknown, indent = 2): string {
  return JSON.stringify(
    redact(value),
    (_key, v) => (typeof v === 'bigint' ? v.toString() : v),
    indent,
  );
}
